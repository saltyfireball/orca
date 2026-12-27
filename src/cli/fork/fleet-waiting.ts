// Fleet view (BAD-1503, FORK.md): `orca fleet waiting`, every open ask on the owner across this
// computer and its paired servers: each bot's Needs you items with their asks and options
// (`bots.items.list`); and from each host's `fork.fleet.ownerAsks`, workers' questions and escalations
// nothing answered whose Run no bot, other computer or live agent chat coordinates, and questions one
// bot sent another for the owner that no reply answered. A host without BAD-1503 lists only items.
// A Run whose coordinator chat is gone has ended: its asks are counted per host, not listed, unless
// asked for (`includeEnded`), and never once older than FLEET_ENDED_DAYS.
import type { BotItem } from '../../shared/bots/items/bot-items'
import type { ForkWorkerCoordinator } from '../../shared/fork/agent-worker-line'
import {
  FLEET_WINDOW_DAYS,
  FORK_FLEET_OWNER_ASKS_METHOD,
  type FleetOwnerRequest,
  type FleetRunAsk,
  type ForkFleetOwnerAsksResult
} from '../../shared/fork/fleet-wire'
import { ownerHardGates, type OwnerHardGate } from '../../shared/fork/owner-relay'
import { oneLine } from '../workspaces/worktree-ps-format'
import { RuntimeClientError } from '../runtime/connection/types'
import { fleetItem } from './fleet-now'
import { FLEET_CALL_TIMEOUT_MS, fleetRead, type FleetHost, type FleetRoster } from './fleet-hosts'

type HostPlace = {
  machine: string
  /** What `--on` takes for a paired server's; null here. */
  on: string | null
}

export type FleetWaitingItem = HostPlace & {
  kind: 'item'
  bot: string
  number: number
  title: string
  ask: string | null
  /** Each question line with its quick replies, the recommended one named. */
  questions: { question: string; options: string[]; recommended: string | null }[]
  /** `--question` for an answer to exactly this ask. */
  questionId: string | null
  hardGates: OwnerHardGate[]
  link: string
}

export type FleetWaitingQuestion = HostPlace & {
  kind: 'question'
  /** The message id: what `orca fleet answer --message` and `orchestration reply --id` take. */
  id: string
  type: string
  from: string
  to: string
  subject: string | null
  text: string | null
  at: number
  /** Why it waits on the owner. */
  why: 'person-run' | 'coordinator-gone'
  hardGates: OwnerHardGate[]
  /** The asking worker, as a chat link opens it. */
  link: string
}

export type FleetWaitingRequest = FleetOwnerRequest &
  HostPlace & { kind: 'request'; hardGates: OwnerHardGate[] }

/** A host's asks from ended Runs that the list leaves out. */
export type FleetEndedCount = HostPlace & { count: number }

type FleetCounts = { items: number; questions: number; requests: number; ended: number }

export type FleetWaitingTotals = FleetCounts & { byHost: Record<string, FleetCounts> }

export type FleetWaitingResult = {
  items: FleetWaitingItem[]
  questions: FleetWaitingQuestion[]
  requests: FleetWaitingRequest[]
  /** Per host, the asks from ended Runs left out of `questions` (all listed with includeEnded). */
  ended: FleetEndedCount[]
  /** How many of each, in all and per host, so a reader can size the list without it. */
  totals: FleetWaitingTotals
  /** A host or bot whose read failed, and why. */
  errors: string[]
  unreachable: string[]
}

/** Live agent chats across the hosts read, by bare Orca session id. */
export type FleetLiveChats = ReadonlySet<string>

/** An ended Run's ask older than this is history, listed by nothing. */
export const FLEET_ENDED_DAYS = 7

export type FleetWaitingOptions = {
  days?: number
  /** List the asks from ended Runs too, in place of counting them. */
  includeEnded?: boolean
  now?: number
}

type HostAsks = {
  questions: FleetWaitingQuestion[]
  requests: FleetWaitingRequest[]
  ended: number
}

const placeOf = (host: FleetHost): HostPlace => ({
  machine: host.machine,
  on: host.server?.on ?? null
})

function waitingItem(item: BotItem, botId: string, bot: string, host: FleetHost): FleetWaitingItem {
  const decisions = item.question?.decisions ?? []
  return {
    kind: 'item',
    bot,
    ...placeOf(host),
    number: item.number,
    title: item.title,
    ask: oneLine(item.question?.text ?? null),
    questions: decisions.map((decision) => ({
      question: decision.question,
      options: decision.replies.map((reply) => reply.label),
      recommended: decision.replies.find((reply) => reply.recommended)?.label ?? null
    })),
    questionId: item.question?.eventId ?? null,
    hardGates: ownerHardGates([
      item.title,
      item.description,
      item.question?.text,
      ...decisions.flatMap((d) => [d.question, ...d.replies.flatMap((r) => [r.label, r.detail])])
    ]),
    link: fleetItem(item, botId).link
  }
}

const bareSession = (id: string): string => id.replace(/^orca_session_id:/, '')

/** Why a Run's ask waits on the owner; null when a bot, another computer or a live chat coordinates it. */
export function ownerWaitReason(
  coordinator: ForkWorkerCoordinator,
  live: FleetLiveChats
): FleetWaitingQuestion['why'] | null {
  // A bot's Run is the bot's to answer; one coordinated from another computer is listed there.
  if (coordinator.bot || coordinator.coordinatedFrom) {
    return null
  }
  if (!coordinator.chat) {
    return 'person-run'
  }
  return live.has(bareSession(coordinator.chat)) ? null : 'coordinator-gone'
}

function waitingQuestion(
  ask: FleetRunAsk,
  host: FleetHost,
  why: FleetWaitingQuestion['why']
): FleetWaitingQuestion {
  return {
    kind: 'question',
    ...placeOf(host),
    id: ask.id,
    type: ask.type,
    from: ask.from,
    to: ask.to,
    subject: oneLine(ask.subject),
    text: oneLine(ask.text),
    at: ask.at,
    why,
    hardGates: ownerHardGates([ask.subject, ask.text]),
    link: ask.from
  }
}

async function hostAsks(
  host: FleetHost,
  live: FleetLiveChats,
  options: Required<FleetWaitingOptions>
): Promise<HostAsks> {
  const { days } = options
  const { runAsks, requests } = (
    await host.client
      .call<ForkFleetOwnerAsksResult>(
        FORK_FLEET_OWNER_ASKS_METHOD,
        { days },
        { timeoutMs: FLEET_CALL_TIMEOUT_MS }
      )
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new Error('this host needs a Blackfish build with BAD-1503 to list them')
        }
        throw error
      })
  ).result
  const endedSince = options.now - FLEET_ENDED_DAYS * 86_400_000
  const questions: FleetWaitingQuestion[] = []
  let ended = 0
  for (const ask of runAsks) {
    const why = ownerWaitReason(ask.coordinator, live)
    if (!why || (why === 'coordinator-gone' && ask.at < endedSince)) {
      continue
    }
    if (why === 'coordinator-gone' && !options.includeEnded) {
      ended += 1
      continue
    }
    questions.push(waitingQuestion(ask, host, why))
  }
  return {
    questions,
    ended,
    requests: requests.map((request) => ({
      ...request,
      kind: 'request',
      ...placeOf(host),
      hardGates: ownerHardGates([request.subject, request.text])
    }))
  }
}

async function botItems(bot: FleetRoster['bots'][number], host: FleetHost) {
  const read = await fleetRead(
    async () =>
      (
        await host.client.call<{ items: BotItem[] }>(
          'bots.items.list',
          { botId: bot.id, statuses: ['needs_you'], everyone: true, limit: 100 },
          { timeoutMs: FLEET_CALL_TIMEOUT_MS }
        )
      ).result.items
  )
  return {
    rows: (read.value ?? []).map((item) => waitingItem(item, bot.id, bot.name, host)),
    error: read.error ? `${bot.name} items (${host.machine}): ${read.error}` : null
  }
}

function totalsOf(
  rows: readonly (HostPlace & { kind: 'item' | 'question' | 'request' })[],
  ended: readonly FleetEndedCount[]
): FleetWaitingTotals {
  const zero = (): FleetCounts => ({ items: 0, questions: 0, requests: 0, ended: 0 })
  const all = zero()
  const byHost: Record<string, FleetCounts> = {}
  const add = (machine: string, key: keyof FleetCounts, count: number) => {
    all[key] += count
    const host = (byHost[machine] ??= zero())
    host[key] += count
  }
  const keys = { item: 'items', question: 'questions', request: 'requests' } as const
  rows.forEach((row) => add(row.machine, keys[row.kind], 1))
  ended.forEach((host) => add(host.machine, 'ended', host.count))
  return { ...all, byHost }
}

export async function readFleetWaiting(
  roster: FleetRoster,
  live: FleetLiveChats,
  options: FleetWaitingOptions = {}
): Promise<FleetWaitingResult> {
  const read: Required<FleetWaitingOptions> = {
    days: options.days ?? FLEET_WINDOW_DAYS,
    includeEnded: options.includeEnded ?? false,
    now: options.now ?? Date.now()
  }
  const [items, perHost] = await Promise.all([
    Promise.all(roster.bots.map((bot) => botItems(bot, roster.hostOf(bot)))),
    Promise.all(
      roster.hosts.map(async (host) => ({
        host,
        read: await fleetRead(() => hostAsks(host, live, read))
      }))
    )
  ])
  const listed = {
    items: items.flatMap((bot) => bot.rows),
    questions: perHost
      .flatMap(({ read }) => read.value?.questions ?? [])
      .toSorted((a, b) => b.at - a.at),
    requests: perHost
      .flatMap(({ read }) => read.value?.requests ?? [])
      .toSorted((a, b) => b.at - a.at)
  }
  const ended = perHost.flatMap(({ host, read }) =>
    read.value?.ended ? [{ ...placeOf(host), count: read.value.ended }] : []
  )
  return {
    ...listed,
    ended,
    totals: totalsOf([...listed.items, ...listed.questions, ...listed.requests], ended),
    errors: [
      ...items.flatMap((bot) => (bot.error ? [bot.error] : [])),
      ...perHost.flatMap(({ host, read }) =>
        read.error ? [`${host.machine} questions and bot requests: ${read.error}`] : []
      )
    ],
    unreachable: roster.unreachable
  }
}
