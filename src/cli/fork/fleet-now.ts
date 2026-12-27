// Fleet view (BAD-1503, FORK.md): `orca fleet now`, what every bot is doing. Per bot, from the host
// that runs it: its open items (`bots.items.list`), its live workers (`bots.work.list`), its open
// chats (`bots.chats`) with each one's state from `worktree ps`, and its last ask and answer.
import type { BotItem } from '../../shared/bots/items/bot-items'
import type { BotChatRow } from '../../shared/bots/chats/bot-chat-row'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/chats/bot-chat-row'
import type { BotWorkListResult } from '../../shared/bots/work/bot-work-list'
import { formatBotDeepLink } from '../../shared/bot-deep-link'
import { forkCardKeyOf } from '../../shared/fork/work-place'
import type { BotRosterEntry } from '../../shared/bot-roster'
import { agentStateWords, oneLine } from '../workspaces/worktree-ps-format'
import { FLEET_CALL_TIMEOUT_MS, fleetRead, type FleetHost, type FleetRoster } from './fleet-hosts'

/** Most chats a bot lists, newest first. */
export const FLEET_CHATS_MAX = 5
const ITEMS_MAX = 50

export type FleetItem = {
  number: number
  status: string
  title: string
  /** What it waits on: the owner's answer (Needs you), or the thing it waits for (Waiting). */
  waits: string | null
  link: string
}

export type FleetWorker = {
  task: string
  machine: string
  state: string
  /** Epoch ms it started; null when not known. */
  since: number | null
  card: string | null
  pr: string | null
  note: string | null
  link: string
}

export type FleetChat = {
  id: string
  title: string | null
  /** The agent's state from `worktree ps`; null when no row names the chat. */
  state: string | null
  active: number
  card: string | null
  link: string
}

export type FleetBotNow = {
  name: string
  machine: string
  purpose: string | null
  items: FleetItem[]
  workers: FleetWorker[]
  chats: FleetChat[]
  last: { chat: string; asked: string | null; said: string | null } | null
  /** Reads that failed on this bot's host, by what was read. */
  errors?: string[]
}

export type FleetNowResult = { bots: FleetBotNow[]; unreachable: string[] }

/** Each open chat's agent state, by its Orca session id, across this computer and paired servers. */
export type FleetChatStates = ReadonlyMap<string, string>

function itemWaits(item: BotItem): string | null {
  if (item.status === 'needs_you') {
    return oneLine(item.question?.gist ?? item.question?.text ?? null)
  }
  return item.status === 'waiting' ? oneLine(item.wait?.text ?? null) : null
}

export function fleetItem(item: BotItem, botId: string): FleetItem {
  return {
    number: item.number,
    status: item.status,
    title: item.title,
    waits: itemWaits(item),
    link: formatBotDeepLink({ botId, botItem: item.number })
  }
}

function liveWorkers(work: BotWorkListResult, machine: string): FleetWorker[] {
  return work.items
    .filter((worker) => worker.state === 'working')
    .map((worker) => ({
      task: worker.title,
      machine: worker.server ?? machine,
      state: worker.idle ? 'idle' : 'working',
      since: worker.startedAt,
      card: forkCardKeyOf(worker.title, worker.workspace),
      pr: worker.pr?.url ?? null,
      note: oneLine(worker.progressNote ?? null),
      link: `dispatch:${worker.dispatchId}`
    }))
}

function openChats(chats: readonly BotChatRow[], states: FleetChatStates): FleetChat[] {
  return chats
    .filter((chat) => !chat.closed)
    .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
    .slice(0, FLEET_CHATS_MAX)
    .map((chat) => {
      const state = states.get(chat.id)
      return {
        id: chat.id,
        title: chat.title,
        state: state ? agentStateWords(state) : null,
        active: chat.lastActivityAt,
        card: forkCardKeyOf(chat.title, chat.lastAsked),
        link: `${BOT_CHAT_ID_PREFIX}${chat.id}`
      }
    })
}

function lastExchange(chats: readonly BotChatRow[]): FleetBotNow['last'] {
  const chat = chats
    .filter((row) => row.lastAsked || row.lastSaid)
    .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)[0]
  return chat
    ? {
        chat: `${BOT_CHAT_ID_PREFIX}${chat.id}`,
        asked: oneLine(chat.lastAsked),
        said: oneLine(chat.lastSaid)
      }
    : null
}

async function botNow(
  bot: BotRosterEntry,
  host: FleetHost,
  states: FleetChatStates
): Promise<FleetBotNow> {
  const call = <T>(method: string, params: Record<string, unknown>) =>
    fleetRead(
      async () =>
        (await host.client.call<T>(method, params, { timeoutMs: FLEET_CALL_TIMEOUT_MS })).result
    )
  const [items, work, chats] = await Promise.all([
    call<{ items: BotItem[] }>('bots.items.list', {
      botId: bot.id,
      everyone: true,
      limit: ITEMS_MAX
    }),
    call<BotWorkListResult>('bots.work.list', { botId: bot.id }),
    call<{ chats: BotChatRow[] }>('bots.chats', { botId: bot.id })
  ])
  const errors = [
    ...(items.error ? [`items: ${items.error}`] : []),
    ...(work.error ? [`workers: ${work.error}`] : []),
    ...(chats.error ? [`chats: ${chats.error}`] : [])
  ]
  return {
    name: bot.name,
    machine: host.machine,
    purpose: bot.specialty,
    items: (items.value?.items ?? []).map((item) => fleetItem(item, bot.id)),
    workers: work.value ? liveWorkers(work.value, host.machine) : [],
    chats: chats.value ? openChats(chats.value.chats, states) : [],
    last: chats.value ? lastExchange(chats.value.chats) : null,
    ...(errors.length ? { errors } : {})
  }
}

export async function readFleetNow(
  roster: FleetRoster,
  states: FleetChatStates,
  only?: string
): Promise<FleetNowResult> {
  const key = only?.trim().toLowerCase()
  const bots = key
    ? roster.bots.filter((bot) => bot.name.toLowerCase() === key || bot.id === only)
    : roster.bots
  return {
    bots: await Promise.all(bots.map((bot) => botNow(bot, roster.hostOf(bot), states))),
    unreachable: roster.unreachable
  }
}
