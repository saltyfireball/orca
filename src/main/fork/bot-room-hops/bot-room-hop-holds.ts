// Bot room hop limit (BAD-801, FORK.md "Bot room hop limit"): the hand-offs held at the limit, kept
// beside the room store in a fork table so a restart keeps them. They live in memory and are written
// through the fork tables queue (BAD-1645); a hold and a Continue's claim are on disk before anything
// acts on them.
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import {
  forkTableReady,
  forkTablesInstalled,
  forkTableWrite
} from '../fork-tables/fork-tables-client'

/** held: waiting on the owner. continuing: claimed by a Continue whose wake has not finished (a
 *  restart settles it). continued: the owner's Continue let it go on once. dismissed: the owner left
 *  the room as it was. moot: a later person post or a Stop ended the chain. */
export type BotRoomHopHoldState = 'held' | 'continuing' | 'continued' | 'dismissed' | 'moot'

/** Which limit held it: the chain's depth (forkBotRoomHopLimit) or the post's woken turns
 *  (forkBotRoomTurnCap, BAD-844). */
export type BotRoomHopHeldBy = 'hops' | 'turns'

/** A hold the owner let go on: it passes the limit once and starts a fresh count. */
export function botRoomHopHoldLetGo(hold: BotRoomHopHold | null): boolean {
  return hold?.state === 'continuing' || hold?.state === 'continued'
}

/** One member turn whose hand-off was held at the limit. */
export type BotRoomHopHold = {
  operationId: string
  messageId: string
  groupId: string
  threadId: string | null
  /** The person's post the chain runs under, which names its inbox entry. */
  rootRequestId: string
  /** The sequence of the request the held line serves, which a Stop ends. */
  rootSequence: number
  /** The room's newest sequence when it was held; a request line past it makes the hold moot. */
  heldAfter: number
  /** The hop the hand-off would have been. */
  hop: number
  heldBy: BotRoomHopHeldBy
  /** The turns the post had woken since its count started, when it was held. */
  woken: number
  replyFull: string
  replySaved: string
  targets: string[]
  heldAt: number
  state: BotRoomHopHoldState
}

function holdRow(row: Record<string, unknown>): BotRoomHopHold {
  const targets: unknown = JSON.parse(String(row.targets))
  return {
    operationId: String(row.operation_id),
    messageId: String(row.message_id),
    groupId: String(row.group_id),
    threadId: row.thread_id === null ? null : String(row.thread_id),
    rootRequestId: String(row.root_request_id),
    rootSequence: Number(row.root_sequence),
    heldAfter: Number(row.held_after),
    hop: Number(row.hop),
    heldBy: row.held_by === 'turns' ? 'turns' : 'hops',
    woken: Number(row.woken ?? 0),
    replyFull: String(row.reply_full),
    replySaved: String(row.reply_saved),
    targets: Array.isArray(targets) ? targets.map(String) : [],
    heldAt: Number(row.held_at),
    state: STATES.find((state) => state === row.state) ?? 'moot'
  }
}

const STATES: readonly BotRoomHopHoldState[] = [
  'held',
  'continuing',
  'continued',
  'dismissed',
  'moot'
]

const holds = new ForkKeyedTable<BotRoomHopHold>('hopHolds.load', (rows) =>
  loadedRows(rows).flatMap((row) => {
    try {
      return [[String(row.operation_id), holdRow(row)] as const]
    } catch {
      return []
    }
  })
)

export function readBotRoomHopHold(operationId: string): BotRoomHopHold | null {
  return holds.get(operationId) ?? null
}

/** Holds still being written, by turn: a second look at one waits for its write. */
const saving = new Map<string, Promise<boolean>>()

/** False until the holds on disk are in memory: a guard then fails closed (BAD-1645). */
export function botRoomHopHoldsReady(): Promise<boolean> {
  return forkTableReady(holds)
}

/** The turn's hold once any write of it has landed; throws when that write failed. */
export async function savedBotRoomHopHold(operationId: string): Promise<BotRoomHopHold | null> {
  const pending = saving.get(operationId)
  if (pending && !(await pending)) {
    throw new Error('the held bot room hand-off could not be saved')
  }
  return readBotRoomHopHold(operationId)
}

/** Saves a held hand-off; a replay of the same turn keeps the first. Resolves once it is on disk;
 *  a hold that cannot be written is dropped and fails the hand-off, as a failed insert did, so the
 *  turn stays unmarked and a later replay of its end decides again. */
export async function saveBotRoomHopHold(hold: Omit<BotRoomHopHold, 'state'>): Promise<void> {
  if (holds.has(hold.operationId)) {
    await savedBotRoomHopHold(hold.operationId)
    return
  }
  const row: BotRoomHopHold = { ...hold, state: 'held' }
  holds.set(hold.operationId, row)
  const write = forkTableWrite('hopHolds.save', [hold])
  saving.set(hold.operationId, write)
  const landed = await write
  if (saving.get(hold.operationId) === write) {
    saving.delete(hold.operationId)
  }
  if (!landed) {
    if (holds.get(hold.operationId) === row) {
      holds.delete(hold.operationId)
    }
    throw new Error('the held bot room hand-off could not be saved')
  }
}

/** Every hold in `state` (held: still waiting on the owner), oldest first; one group's when given. */
export function heldBotRoomHops(
  groupId?: string,
  state: BotRoomHopHoldState = 'held'
): BotRoomHopHold[] {
  return [...holds.values()]
    .filter((hold) => hold.state === state && (groupId === undefined || hold.groupId === groupId))
    .sort((a, b) => a.heldAt - b.heldAt)
}

/** Moves one hold from `from` (held) to `state` in memory, written after; false when it was not
 *  there (a second Continue, a race). */
export function settleBotRoomHopHold(
  operationId: string,
  state: BotRoomHopHoldState,
  from: BotRoomHopHoldState = 'held'
): boolean {
  const hold = holds.get(operationId)
  if (hold?.state !== from) {
    return false
  }
  hold.state = state
  void forkTableWrite('hopHolds.settle', [operationId, state, from])
  return true
}

/** A Continue's claim: decided in memory, so two cannot both take it, and true only once it is on
 *  disk, so a restart never finds the hold still held after its wake. One that could not be written
 *  is given back. */
export async function claimBotRoomHopHold(
  operationId: string,
  state: BotRoomHopHoldState,
  from: BotRoomHopHoldState = 'held'
): Promise<boolean> {
  const hold = holds.get(operationId)
  if (hold?.state !== from) {
    return false
  }
  hold.state = state
  let moved = 0
  const landed = await forkTableWrite('hopHolds.settle', [operationId, state, from], (n) => {
    moved = Number(n)
  })
  // No database installed: memory is all there is. Otherwise the row on disk must have moved too.
  if (landed && (moved === 1 || !forkTablesInstalled())) {
    return true
  }
  if (hold.state === state) {
    hold.state = from
  }
  return false
}

/** Drops the holds of rooms that are gone: a removed room takes its holds with it. True when any
 *  went; a drop that never lands is made again by the next start's prune. */
export function pruneBotRoomHopHolds(liveGroupIds: ReadonlySet<string>): boolean {
  const gone = [...holds.values()].filter((hold) => !liveGroupIds.has(hold.groupId))
  for (const hold of gone) {
    holds.delete(hold.operationId)
  }
  if (gone.length > 0) {
    void forkTableWrite('hopHolds.drop', [gone.map((hold) => hold.operationId)])
  }
  return gone.length > 0
}

/** Where `post`'s woken-turn count starts: after the last hold the owner let go on, or 0. */
export function botRoomTurnCountStart(postId: string): number {
  let since = 0
  for (const hold of holds.values()) {
    if (hold.rootRequestId === postId && botRoomHopHoldLetGo(hold)) {
      since = Math.max(since, hold.heldAfter)
    }
  }
  return since
}
