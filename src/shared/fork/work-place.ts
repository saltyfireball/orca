// BAD-1471 (FORK.md "Where work happens"): where an item's, a message's and a chat's work runs, as the
// Items rows, chat links and the sidebar show it.
import {
  BOT_ITEM_OPEN_STATUSES,
  botItemLinksOnePerChain,
  isLiveBotItemWorker,
  type BotItem,
  type BotItemLinkView
} from '../bots/items/bot-items'

import type { BotChatTreeWorker } from '../bots/chat-tree/bot-chat-tree'

type DispatchLink = Extract<BotItemLinkView, { kind: 'dispatch' }>

/** A translator either platform passes: a key and its English. */
export type ForkWorkSay = (key: string, fallback: string) => string

/** A worker's state as an Items row's work line says it, lower case after its title and computer. */
export function forkWorkerStateWord(state: BotChatTreeWorker['state'], say: ForkWorkSay): string {
  switch (state) {
    case 'running':
      return say('fork.workPlace.state.working', 'working')
    case 'needs-you':
      return say('fork.workPlace.state.needsYou', 'needs you')
    case 'asking-bot':
      return say('fork.workPlace.state.asking', 'asking')
    case 'unreachable':
      return say('fork.workPlace.state.outOfContact', 'out of contact')
    case 'done':
      return say('fork.workPlace.state.finished', 'finished')
    case 'failed':
      return say('fork.workPlace.state.failed', 'failed')
  }
}

/** The computer an Items row names for a worker: the one its host named, else the bot's own. */
export function forkItemWorkComputer(
  link: Pick<DispatchLink, 'host'>,
  botComputer: string
): string {
  return link.host?.trim() || botComputer
}

/** The workers an Items row names in full (the first, live first); the rest are a count. */
export const FORK_ITEM_WORK_PLACES_SHOWN = 1

/** Open items show where their work runs; a closed one's workers are history, in its view. */
const OPEN_STATUSES: ReadonlySet<BotItem['status']> = new Set(BOT_ITEM_OPEN_STATUSES)

/** The workers an Items row names: one per follow-up chain, live ones first, then the newest. An In
 *  progress item names its finished workers too, so it says where its work ran; any other open item
 *  names only live ones. Started before a worker ran, a start that never ran is no place. */
export function forkItemWorkPlaces(item: Pick<BotItem, 'status' | 'links'>): DispatchLink[] {
  if (!OPEN_STATUSES.has(item.status)) {
    return []
  }
  const workers = botItemLinksOnePerChain(item.links).filter(
    (link): link is DispatchLink => link.kind === 'dispatch' && link.neverStarted !== true
  )
  const shown = item.status === 'working' ? workers : workers.filter(isLive)
  return shown.toSorted(
    (a, b) => Number(isLive(b)) - Number(isLive(a)) || (b.startedAt ?? 0) - (a.startedAt ?? 0)
  )
}

function isLive(link: DispatchLink): boolean {
  return isLiveBotItemWorker(link.state)
}

/** Whether two reads of an item name the same workers the same way, for a row that skips unchanged
 *  items: a worker's state changes without the item's version. */
export function forkItemWorkPlacesEqual(
  a: Pick<BotItem, 'status' | 'links'>,
  b: Pick<BotItem, 'status' | 'links'>
): boolean {
  const left = forkItemWorkPlaces(a)
  const right = forkItemWorkPlaces(b)
  return (
    left.length === right.length &&
    left.every((link, index) => {
      const other = right[index]!
      return (
        link.ref === other.ref &&
        link.latest === other.latest &&
        link.title === other.title &&
        link.state === other.state &&
        link.host === other.host &&
        link.server?.environmentId === other.server?.environmentId
      )
    })
  )
}

/** What a chat link opens: a worker by its Dispatch, or a chat by its Orca session id. */
export type ForkWorkLinkTarget = { kind: 'dispatch'; id: string } | { kind: 'chat'; id: string }

const ID = '[A-Za-z0-9][A-Za-z0-9_.-]{0,127}'
const LINK_TARGET = new RegExp(`^(dispatch|orca_session_id|chat):(${ID})$`)

/** `dispatch:<id>`, `orca_session_id:<id>` or `chat:<id>`, as an agent links the work it started or
 *  handed on; null for any other link. */
export function forkWorkLinkTarget(url: string | null | undefined): ForkWorkLinkTarget | null {
  const match = LINK_TARGET.exec(url?.trim() ?? '')
  if (!match) {
    return null
  }
  return match[1] === 'dispatch'
    ? { kind: 'dispatch', id: match[2]! }
    : { kind: 'chat', id: match[2]! }
}

/** The address Orca's open route takes for a link target. */
export function forkWorkLinkAddress(target: ForkWorkLinkTarget): string {
  return target.kind === 'dispatch' ? `dispatch:${target.id}` : `orca_session_id:${target.id}`
}

// A Dispatch or chat named in an agent's words: `dispatch:ctx_...`, a bare `ctx_` id, or
// `orca_session_id:...`. A Dispatch id is `ctx_` and hex; a session id is a UUID or a word id.
const WORK_MENTION =
  /(?<![\w:/.-])(?:dispatch:(ctx_[0-9a-f]{6,64})|(ctx_[0-9a-f]{6,64})|orca_session_id:([A-Za-z0-9][A-Za-z0-9_-]{2,127}))(?![\w-])/g

export type ForkWorkMention = { start: number; end: number; target: ForkWorkLinkTarget }

/** Where a text names a worker or a chat, in order. */
export function forkWorkMentions(text: string): ForkWorkMention[] {
  return [...text.matchAll(WORK_MENTION)].map((match) => {
    const dispatch = match[1] ?? match[2]
    return {
      start: match.index,
      end: match.index + match[0].length,
      target: dispatch ? { kind: 'dispatch', id: dispatch } : { kind: 'chat', id: match[3]! }
    }
  })
}

const CARD_KEY = /(?<![A-Za-z0-9-])([A-Z][A-Z0-9]{1,9}-\d{1,6})(?![A-Za-z0-9])/

/** The first card key (`ABC-123`) a text names; null when it names none. */
export function forkCardKeyOf(...texts: readonly (string | null | undefined)[]): string | null {
  for (const text of texts) {
    const match = text ? CARD_KEY.exec(text) : null
    if (match) {
      return match[1]!
    }
  }
  return null
}

// A branch that starts with its card's key, after any owner prefix: `owner/abc-12-slug`.
const BRANCH_CARD_KEY = /^(?:[^/]+\/)*([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})(?:[-_/]|$)/

/** The card key a branch name starts with, as the card's own key (`ABC-12`); null when none. */
export function forkBranchCardKey(branch: string | null | undefined): string | null {
  const match = branch ? BRANCH_CARD_KEY.exec(branch) : null
  return match ? match[1]!.toUpperCase() : null
}

/** The card a running agent is about: the key its branch (else its workspace's name) starts with, else
 *  one its workspace, chat or task names. */
export function forkWorkCardKey(place: {
  branch?: string | null
  workspaceName?: string | null
  conversationName?: string | null
  task?: string | null
}): string | null {
  return (
    forkBranchCardKey(place.branch) ??
    forkBranchCardKey(place.workspaceName) ??
    forkCardKeyOf(place.workspaceName, place.conversationName, place.task)
  )
}

export type ForkTitledChat = {
  chatId: string
  title: string
  /** What was last asked in it. */
  asked?: string
  /** The last thing said in it. */
  preview?: string
}

const TELL_CHARS = 200

/** For chats that share a title with another listed chat, what tells each apart: the card it is
 *  about, else what was last asked in it, else the last thing said. A chat with a title of its own, or
 *  with nothing to tell, has none. */
export function forkChatTitleTells(chats: readonly ForkTitledChat[]): Map<string, string> {
  const count = new Map<string, number>()
  for (const chat of chats) {
    const key = chat.title.trim().toLowerCase()
    count.set(key, (count.get(key) ?? 0) + 1)
  }
  const tells = new Map<string, string>()
  for (const chat of chats) {
    if ((count.get(chat.title.trim().toLowerCase()) ?? 0) < 2) {
      continue
    }
    const card = forkCardKeyOf(chat.asked, chat.preview)
    const words = (card ?? chat.asked ?? chat.preview ?? '').replace(/\s+/g, ' ').trim()
    if (words) {
      // The row truncates it to fit; the cap only bounds what a long message carries.
      tells.set(chat.chatId, words.slice(0, TELL_CHARS))
    }
  }
  return tells
}

type RowPlaced = (item: BotItem) => boolean

const hasWorkPlaces: RowPlaced = (item) => forkItemWorkPlaces(item).length > 0
const placedWithWork = new WeakMap<RowPlaced, RowPlaced>()

/** Which Items rows draw a second line: those naming their chat, and those naming their workers. The
 *  same predicate for the same input, so a list keyed on it keeps its geometry. */
export function forkItemRowPlaced(placed: RowPlaced | null | undefined): RowPlaced {
  if (!placed) {
    return hasWorkPlaces
  }
  let both = placedWithWork.get(placed)
  if (!both) {
    both = (item) => placed(item) || hasWorkPlaces(item)
    placedWithWork.set(placed, both)
  }
  return both
}

/** The bot rule that makes an announced start or handoff one click from where it was said. */
export const FORK_WORK_LINK_RULE =
  '- When you tell your owner that work started or moved somewhere else (a worker, a chat you handed it to, a routed card), link it where you say it: the worker as [its task in plain words](dispatch:<Dispatch ID>), a chat as [what it is doing](orca_session_id:<id>). Orca turns these into links that open that worker or chat, on whichever computer it runs.'

/** The tells of a bot's listed chats; Home Chat is named apart and never shares its title. */
export function forkSidebarChatTells(
  chats: readonly (ForkTitledChat & { origin: string })[]
): Map<string, string> {
  return forkChatTitleTells(chats.filter((chat) => chat.origin !== 'home'))
}

/** What tells a chat from another with its title. */
export type ForkToldChat = { tell: string | undefined }

/** A chat row's line under its title: a shared title's tell leads, unless the line already says it. */
export function forkToldChatLine(tell: string | undefined, line: string): string {
  return tell && !line.includes(tell) ? [tell, line].filter(Boolean).join(' \u00b7 ') : line
}
