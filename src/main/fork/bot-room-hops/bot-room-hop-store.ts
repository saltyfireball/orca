// Bot room hop limit (BAD-801, FORK.md "Bot room hop limit"): how deep a room line sits in its chain
// of hand-offs, read from the stored lines themselves (the holds are in bot-room-hop-holds.ts). These
// read upstream's room messages through its BotGroupStore, as upstream's own room code does. Only a person's post starts a
// count (BAD-844): a line agents made (an item change, a late worker report) carries on the chain.
import type { BotGroupMessage } from '../../../shared/bots/groups/bot-group-schema'
import type { BotGroupStore } from '../../bots/groups/bot-group-store'
import { botRoomHopHoldLetGo, readBotRoomHopHold } from './bot-room-hop-holds'

const HANDOFF_PREFIX = 'handoff:'

/** The operation of the member turn whose reply woke this hand-off line; null for any other line. */
export function handOffSpeakerOperation(line: BotGroupMessage): string | null {
  const woken = line.turns[0]?.botId
  const suffix = `:${woken}`
  if (
    line.mentioned !== true ||
    woken === undefined ||
    !line.id.startsWith(HANDOFF_PREFIX) ||
    !line.id.endsWith(suffix)
  ) {
    return null
  }
  const operationId = line.id.slice(HANDOFF_PREFIX.length, -suffix.length)
  return operationId || null
}

/** The latest hand-off line stored before `sequence` in `line`'s room and thread; under its own
 *  request when it has one, under any otherwise (a line agents made carries on the room's chain). */
function latestHandOffBefore(store: BotGroupStore, line: BotGroupMessage): BotGroupMessage | null {
  const row = line.rootRequestId
    ? store.db
        .prepare(
          `SELECT id FROM bot_group_messages WHERE group_id = ? AND sequence < ? AND id LIKE 'handoff:%'
             AND json_extract(record, '$.rootRequestId') = ? ORDER BY sequence DESC LIMIT 1`
        )
        .get(line.groupId, line.sequence, line.rootRequestId)
    : store.db
        .prepare(
          `SELECT id FROM bot_group_messages WHERE group_id = ? AND sequence < ? AND id LIKE 'handoff:%'
             AND coalesce(json_extract(record, '$.threadId'), '') = ?
           ORDER BY sequence DESC LIMIT 1`
        )
        .get(line.groupId, line.sequence, line.threadId ?? '')
  return row ? store.message(String(row.id)) : null
}

/**
 * How many hand-offs lead from the person's post to `line`: 0 for the post, one more per hand-off
 * line up the chain. One reply naming several members wakes them all at the same depth. A hand-off
 * the owner let go on starts a fresh count at 1. A mail line (a peer reply, a worker report) adds
 * no hop: it carries on from the latest hand-off under its request. A line agents made that serves
 * no post (an item change, a late worker report) carries on from the room's latest hand-off.
 */
export function botRoomHandOffDepth(store: BotGroupStore, line: BotGroupMessage): number {
  let depth = 0
  const seen = new Set<string>()
  for (let at: BotGroupMessage | null = line; at && !seen.has(at.id);) {
    seen.add(at.id)
    if (at.author.kind === 'owner') {
      return depth
    }
    const speaker = handOffSpeakerOperation(at)
    if (!speaker) {
      at =
        latestHandOffBefore(store, at) ??
        (at.rootRequestId && at.rootRequestId !== at.id ? store.message(at.rootRequestId) : null)
      continue
    }
    depth += 1
    if (botRoomHopHoldLetGo(readBotRoomHopHold(speaker))) {
      return depth
    }
    at = store.operationMessage(speaker)
  }
  return depth
}

/** The latest person's post in `groupId`'s `threadId` stored before `sequence`. */
function personPostBefore(
  store: BotGroupStore,
  groupId: string,
  threadId: string | undefined,
  sequence: number
): BotGroupMessage | null {
  const row = store.db
    .prepare(
      `SELECT id FROM bot_group_messages WHERE group_id = ? AND sequence < ?
         AND coalesce(json_extract(record, '$.threadId'), '') = ?
         AND json_extract(record, '$.author.kind') = 'owner' ORDER BY sequence DESC LIMIT 1`
    )
    .get(groupId, sequence, threadId ?? '')
  const post = row ? store.message(String(row.id)) : null
  return post?.author.kind === 'owner' ? post : null
}

/** The person's post `line`'s chain runs under: its request when a person wrote it, else (a line
 *  agents made, or one whose request cannot be read) the person's post before that request. */
export function botRoomPersonPost(
  store: BotGroupStore,
  line: BotGroupMessage
): { id: string; sequence: number } {
  const rootId = line.rootRequestId ?? line.id
  const root = rootId === line.id ? line : store.message(rootId)
  if (root?.author.kind === 'owner') {
    return { id: root.id, sequence: root.sequence }
  }
  const sequence = root?.sequence ?? line.rootSequence ?? line.sequence
  const post = personPostBefore(store, line.groupId, line.threadId, sequence)
  return post ? { id: post.id, sequence: post.sequence } : { id: rootId, sequence }
}

/** The members woken by hand-offs under `post` after `since` (its own sequence or later). */
export function botRoomWokenTurns(
  store: BotGroupStore,
  line: Pick<BotGroupMessage, 'groupId' | 'threadId'>,
  post: { id: string; sequence: number },
  since: number
): number {
  const rows = store.db
    .prepare(
      `SELECT id FROM bot_group_messages WHERE group_id = ? AND sequence > ? AND id LIKE 'handoff:%'
         AND coalesce(json_extract(record, '$.threadId'), '') = ?`
    )
    .all(line.groupId, Math.max(post.sequence, since), line.threadId ?? '')
  const postOf = new Map<string, string>()
  return rows.filter((row) => {
    const woken = store.message(String(row.id))
    if (!woken) {
      return false
    }
    const rootId = woken.rootRequestId ?? woken.id
    let id = postOf.get(rootId)
    if (id === undefined) {
      id = botRoomPersonPost(store, woken).id
      postOf.set(rootId, id)
    }
    return id === post.id
  }).length
}

/** Whether a person's post was stored in the room after `sequence`. A line agents made (an item
 *  change, a late worker report) carries on a chain, so it does not count. */
export function requestLineAfter(
  store: BotGroupStore,
  groupId: string,
  threadId: string | null,
  sequence: number
): boolean {
  const rows = store.db
    .prepare(
      `SELECT id FROM bot_group_messages WHERE group_id = ? AND sequence > ?
         AND coalesce(json_extract(record, '$.threadId'), '') = ?
         AND json_extract(record, '$.author.kind') = 'owner'`
    )
    .all(groupId, sequence, threadId ?? '')
  return rows.some((row) => store.message(String(row.id))?.author.kind === 'owner')
}
