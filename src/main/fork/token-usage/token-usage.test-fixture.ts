// BAD-1367 test fixtures: Claude Code session logs as the CLI writes them, and Orca's real
// orchestration and bot-items databases on disk, for a desktop and one paired server. Every name and
// text here is made up.
import { mkdirSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import SyncDatabase from '../../sqlite/sync-database'
import { migrateBotItems } from '../../bots/items/bot-items-schema'
import { STARTED_BY_BOT_SQL } from '../worker-archive/worker-started-by-bot-sql'

export const NOW = Date.parse('2026-06-10T12:00:00Z')
const HOUR = 60 * 60 * 1000

export type Usage = { in: number; read: number; write: number; out: number }

/** One assistant row: the message's usage repeated on each of its content-block rows. */
export function assistantRow(input: {
  id: string
  session: string
  hoursAgo: number
  model: string
  usage: Usage
  cwd: string
  text?: string
}): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: 'assistant',
    timestamp: new Date(NOW - input.hoursAgo * HOUR).toISOString(),
    sessionId: input.session,
    cwd: input.cwd,
    uuid: `${input.id}-${Math.random()}`,
    message: {
      id: input.id,
      type: 'message',
      role: 'assistant',
      model: input.model,
      content: [{ type: 'text', text: input.text ?? 'Private words of a made-up reply.' }],
      usage: {
        input_tokens: input.usage.in,
        cache_read_input_tokens: input.usage.read,
        cache_creation_input_tokens: input.usage.write,
        output_tokens: input.usage.out
      }
    }
  })
}

export function userRow(session: string, hoursAgo: number, text: string): string {
  return JSON.stringify({
    type: 'user',
    timestamp: new Date(NOW - hoursAgo * HOUR).toISOString(),
    sessionId: session,
    message: { role: 'user', content: text }
  })
}

export function appendLog(path: string, rows: readonly string[]): void {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${rows.join('\n')}\n`)
}

/** Left open by the caller, as the app holds it: a read-only reader of a WAL file needs a live writer. */
export function orchestrationDb(path: string): OrchestrationDb {
  const db = new OrchestrationDb(path)
  db.db.exec('PRAGMA foreign_keys = OFF')
  return db
}

export function addDispatch(
  db: OrchestrationDb,
  row: { id: string; task: string; assignee?: string; creator?: string; worktreeId?: string }
): void {
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, task_id, assignee_orca_session_id, creator_orca_session_id)
       VALUES (?, ?, ?, ?)`
    )
    .run(row.id, row.task, row.assignee ?? null, row.creator ?? null)
  if (row.worktreeId) {
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'ready', ?)`
      )
      .run(row.id, row.worktreeId)
  }
}

export function addRemoteDispatch(
  db: OrchestrationDb,
  row: { id: string; task: string; creator: string; environmentId: string }
): void {
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id,
         creator_orca_session_id) VALUES (?, 'peerconv_test', 'run_test', ?, ?, ?)`
    )
    .run(row.id, row.environmentId, row.task, row.creator)
}

/** The row the fork tables worker writes for `forkRecordStartedByBot` (BAD-1645). */
export function addStartedByBot(db: OrchestrationDb, dispatchId: string, bot: string): void {
  STARTED_BY_BOT_SQL['startedByBot.record'](db.db, [dispatchId, bot])
}

/** The bot-items file with items linked to Dispatches, left open as the app's bots worker holds it. */
export function botItemsDb(
  path: string,
  items: readonly { number: number; title: string; ownerBotId: string; dispatchId: string }[]
): SyncDatabase {
  const db = new SyncDatabase(path)
  db.exec('PRAGMA journal_mode = WAL')
  migrateBotItems(db)
  for (const item of items) {
    const uid = `item-${item.number}`
    db.prepare(
      `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
           last_event_id, last_activity_at, created_at, updated_at)
         VALUES (?, ?, ?, 'chat-x', 'chat', ?, 'working', 1, 1, 1, 1, 1)`
    ).run(uid, item.number, item.ownerBotId, item.title)
    db.prepare(
      `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, 'dispatch', ?, 1)`
    ).run(uid, item.dispatchId)
  }
  return db
}

export function projectLog(root: string, folder: string, session: string): string {
  return join(root, folder, `${session}.jsonl`)
}
