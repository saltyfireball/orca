// BAD-1866 (FORK.md "The owner is told when the orchestration database was set aside"): upstream
// copies an unreadable orchestration.db aside and starts a new one, with a console line as its only
// trace. This keeps a record beside the database of when, where the old file went, what it held
// when it can be read and which workers were running, for the notice and the Decision inbox row.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import Database from '../../sqlite/sync-database'

export type SetAsideWorker = {
  dispatchId: string
  taskId: string
  title: string
  handle: string | null
}

/** Counts read from the old file; null where that part could not be read. */
export type SetAsideHeld = {
  tasks: number | null
  openTasks: number | null
  reviewGates: number | null
  doneContracts: number | null
  unreadMail: number | null
}

export type OrchestrationDbSetAside = {
  /** The old file's name, unique per set-aside. */
  id: string
  at: number
  dbPath: string
  aside: string
  error: string
  /** Whether the old file answered any read. */
  readable: boolean
  held: SetAsideHeld
  /** Workers whose dispatch was pending or running in the old file: their Task is gone. */
  workers: SetAsideWorker[]
  noticed: boolean
  dismissed: boolean
}

const RECORD_FILE = 'orchestration-db-set-aside.json'
// A record past this many is the oldest dismissed one and goes.
const MAX_RECORDS = 20
const MAX_WORKERS = 50

export const setAsideRecordFile = (dbPath: string): string => join(dirname(dbPath), RECORD_FILE)

export function readSetAsideRecords(dbPath: string): OrchestrationDbSetAside[] {
  const file = setAsideRecordFile(dbPath)
  if (!existsSync(file)) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) ? (parsed as OrchestrationDbSetAside[]) : []
  } catch {
    return []
  }
}

function writeRecords(dbPath: string, records: OrchestrationDbSetAside[]): void {
  const file = setAsideRecordFile(dbPath)
  const kept = records.length > MAX_RECORDS ? dropOldestDismissed(records) : records
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

function dropOldestDismissed(records: OrchestrationDbSetAside[]): OrchestrationDbSetAside[] {
  const excess = records.length - MAX_RECORDS
  const dropped = new Set(
    records
      .filter((record) => record.dismissed)
      .slice(0, excess)
      .map((record) => record.id)
  )
  return records.filter((record) => !dropped.has(record.id))
}

/** Changes one record; false when it is not there. */
export function updateSetAsideRecord(
  dbPath: string,
  id: string,
  patch: Partial<Pick<OrchestrationDbSetAside, 'noticed' | 'dismissed'>>
): boolean {
  const records = readSetAsideRecords(dbPath)
  const record = records.find((entry) => entry.id === id)
  if (!record) {
    return false
  }
  Object.assign(record, patch)
  writeRecords(dbPath, records)
  return true
}

function count(db: Database, sql: string): number | null {
  try {
    const row = db.prepare(sql).get() as { n?: number } | undefined
    return typeof row?.n === 'number' ? row.n : null
  } catch {
    return null
  }
}

const OPEN_TASK = "status NOT IN ('completed', 'failed')"

function readOld(aside: string): Pick<OrchestrationDbSetAside, 'readable' | 'held' | 'workers'> {
  const none: SetAsideHeld = {
    tasks: null,
    openTasks: null,
    reviewGates: null,
    doneContracts: null,
    unreadMail: null
  }
  let db: Database | null = null
  try {
    db = new Database(aside, { readonly: true, fileMustExist: true })
    const held: SetAsideHeld = {
      tasks: count(db, 'SELECT count(*) AS n FROM tasks'),
      openTasks: count(db, `SELECT count(*) AS n FROM tasks WHERE ${OPEN_TASK}`),
      reviewGates: count(
        db,
        `SELECT count(*) AS n FROM fork_review_gates WHERE task_id IN (SELECT id FROM tasks WHERE ${OPEN_TASK})`
      ),
      doneContracts: count(
        db,
        `SELECT count(*) AS n FROM fork_done_contracts WHERE task_id IN (SELECT id FROM tasks WHERE ${OPEN_TASK})`
      ),
      unreadMail: count(db, 'SELECT count(*) AS n FROM messages WHERE read = 0')
    }
    let workers: SetAsideWorker[] = []
    try {
      workers = (
        db
          .prepare(
            `SELECT d.id AS dispatchId, d.task_id AS taskId, d.assignee_handle AS handle,
               COALESCE(t.display_name, t.task_title, '') AS title
             FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id
             WHERE d.status IN ('pending', 'dispatched')
             ORDER BY d.rowid LIMIT ${MAX_WORKERS}`
          )
          .all() as SetAsideWorker[]
      ).map((row) => ({ ...row, title: row.title ?? '', handle: row.handle ?? null }))
    } catch {
      workers = []
    }
    const readable = Object.values(held).some((value) => value !== null) || workers.length > 0
    return { readable, held, workers }
  } catch {
    return { readable: false, held: none, workers: [] }
  } finally {
    try {
      db?.close()
    } catch {
      // A read-only handle has nothing to keep.
    }
  }
}

/** Called once the new database opened in place of the unreadable one; never throws. */
export function forkRecordOrchestrationDbSetAside(
  dbPath: string,
  aside: string,
  error: unknown,
  now = Date.now()
): void {
  try {
    const record: OrchestrationDbSetAside = {
      id: basename(aside),
      at: now,
      dbPath,
      aside,
      error: error instanceof Error ? error.message : String(error),
      ...readOld(aside),
      noticed: false,
      dismissed: false
    }
    writeRecords(dbPath, [...readSetAsideRecords(dbPath), record])
  } catch (recordError) {
    console.warn('[fork] could not record the orchestration database set-aside', recordError)
  }
}

/** The words of the notice and the inbox row. */
export function setAsideText(record: OrchestrationDbSetAside): { title: string; body: string } {
  const when = new Date(record.at).toISOString().replace('T', ' ').slice(0, 19)
  const parts = [
    `At ${when} UTC the orchestration database could not be read (${record.error.slice(0, 200)}). Orca started a new one and kept the old file at ${record.aside}.`
  ]
  if (record.readable) {
    const { held } = record
    const say = (value: number | null, words: string): string | null =>
      value === null ? null : `${value} ${words}`
    const counts = [
      say(held.tasks, 'Tasks'),
      say(held.openTasks, 'open'),
      say(held.reviewGates, 'open review gates'),
      say(held.doneContracts, 'open done contracts'),
      say(held.unreadMail, 'unread messages')
    ].filter((part): part is string => part !== null)
    parts.push(`The old file held ${counts.join(', ')}; none of it is in the new database.`)
  } else {
    parts.push(
      'The old file could not be read, so what it held (Tasks, review gates, done contracts, mail) is unknown and gone from Orca.'
    )
  }
  if (record.workers.length > 0) {
    const names = record.workers
      .map(
        (worker) => `${worker.title || worker.taskId}${worker.handle ? ` (${worker.handle})` : ''}`
      )
      .join('; ')
    parts.push(
      `Workers running then have lost their Task, so a review gate or done check no longer stands before their report: ${names}. Look at each before you merge its work.`
    )
  } else if (!record.readable) {
    parts.push(
      'Any worker running then has lost its Task: look at its work before you merge it, as no review gate or done check stands before its report.'
    )
  }
  return { title: 'The orchestration database was set aside', body: parts.join(' ') }
}
