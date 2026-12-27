// BAD-1866: a set-aside orchestration database is recorded with its path, what the old file held
// and the workers running then; the owner is told once and the Decision inbox lists it until it is
// dismissed; and the fork tables, opened at the start on the old file, write to the new one.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type * as SchemaMigrate from '../../runtime/orchestration/db/schema/migrate'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import {
  inboxSourceItems,
  pauseFromInboxSource,
  resetForkInboxSourcesForTests
} from '../idle-recovery/idle-recovery-sources'
import { forkTableWrite, forkTableWritesSettled } from '../fork-tables/fork-tables-client'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { readSetAsideRecords } from './set-aside-record'
import { installSetAsideNotice } from './set-aside-notice'

const migration = vi.hoisted((): { failures: Error[] } => ({ failures: [] }))

vi.mock('../../runtime/orchestration/db/schema/migrate', async (importOriginal) => {
  const actual = await importOriginal<typeof SchemaMigrate>()
  return {
    ...actual,
    migrate(orchestration: OrchestrationDb): void {
      const failure = migration.failures.shift()
      if (failure) {
        throw failure
      }
      actual.migrate(orchestration)
    }
  }
})

let directory: string | undefined
let db: OrchestrationDb | undefined
let tables: ForkTablesTestHost | undefined

afterEach(() => {
  migration.failures.length = 0
  tables?.close()
  tables = undefined
  db?.close()
  db = undefined
  resetForkInboxSourcesForTests()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function unreadableDb(): string {
  directory = mkdtempSync(join(tmpdir(), 'orca-set-aside-'))
  const dbPath = join(directory, 'orchestration.db')
  writeFileSync(dbPath, 'not a sqlite file '.repeat(64))
  return dbPath
}

describe('orchestration database set aside', () => {
  it('records the old path, tells the owner once and lists the row until it is dismissed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const dbPath = unreadableDb()
    db = new OrchestrationDb(dbPath)

    const [record] = readSetAsideRecords(dbPath)
    expect(record.aside).toMatch(/orchestration\.db\.corrupt-\d+$/)
    expect(record.readable).toBe(false)

    const notices: { id: string; title: string; body: string }[] = []
    installSetAsideNotice(dbPath, (notice) => notices.push(notice))
    expect(notices).toHaveLength(1)
    expect(notices[0].body).toContain(record.aside)
    expect(notices[0].body).toContain('has lost its Task')

    let rows = (await inboxSourceItems()).filter((item) => item.source === 'orchestration-db')
    expect(rows).toHaveLength(1)
    expect(rows[0].reason).toContain(record.aside)

    // A later start tells no one again; the row stays until dismissed.
    installSetAsideNotice(dbPath, (notice) => notices.push(notice))
    expect(notices).toHaveLength(1)
    expect(await inboxSourceItems()).toHaveLength(1)

    const dismissed = await pauseFromInboxSource(
      { chatId: rows[0].chatId, paused: true, source: 'orchestration-db' },
      0
    )
    expect(dismissed.dismissed).toBe(true)
    rows = (await inboxSourceItems()).filter((item) => item.source === 'orchestration-db')
    expect(rows).toHaveLength(0)
    expect(readSetAsideRecords(dbPath)[0].dismissed).toBe(true)
  })

  it('says what a readable old file held and names the workers that lost their Task', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    directory = mkdtempSync(join(tmpdir(), 'orca-set-aside-held-'))
    const dbPath = join(directory, 'orchestration.db')
    db = new OrchestrationDb(dbPath)
    db.db.exec(`
      INSERT INTO tasks(id, spec, status, task_title) VALUES ('task_a', 'build it', 'dispatched', 'Parser cleanup');
      INSERT INTO tasks(id, spec, status) VALUES ('task_b', 'done one', 'completed');
      INSERT INTO dispatch_contexts(id, task_id, assignee_handle, status)
        VALUES ('ctx_a', 'task_a', 'term_one', 'dispatched');
    `)
    db.close()
    db = undefined
    migration.failures.push(new Error('database disk image is malformed'))

    db = new OrchestrationDb(dbPath)

    const [record] = readSetAsideRecords(dbPath)
    expect(record.readable).toBe(true)
    expect(record.held.tasks).toBe(2)
    expect(record.held.openTasks).toBe(1)
    expect(record.workers).toEqual([
      { dispatchId: 'ctx_a', taskId: 'task_a', title: 'Parser cleanup', handle: 'term_one' }
    ])
    const notices: { body: string }[] = []
    installSetAsideNotice(dbPath, (notice) => notices.push(notice))
    expect(notices[0].body).toContain('2 Tasks, 1 open')
    expect(notices[0].body).toContain('Parser cleanup (term_one)')
    // The new database starts empty.
    expect(db.db.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  })

  it('writes fork tables to the new file, not the one opened at the start', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    directory = mkdtempSync(join(tmpdir(), 'orca-set-aside-tables-'))
    const dbPath = join(directory, 'orchestration.db')
    new OrchestrationDb(dbPath).close()
    // The start loads the fork tables from the file before the orchestration database opens; the
    // file reads, then fails main's open, which sets it aside.
    tables = await installForkTablesForTest(dbPath)
    migration.failures.push(new Error('database disk image is malformed'))
    db = new OrchestrationDb(dbPath)
    const [record] = readSetAsideRecords(dbPath)

    // The row color table hangs a trigger on the bot groups table, which the bots store makes.
    db.db.exec('CREATE TABLE IF NOT EXISTS bot_groups (id TEXT PRIMARY KEY)')
    expect(await forkTableWrite('rowColors.set', ['group-1', '#112233'])).toBe(true)
    await forkTableWritesSettled()

    expect(db.db.prepare('SELECT group_id, color FROM fork_bot_group_row_colors').all()).toEqual([
      { group_id: 'group-1', color: '#112233' }
    ])
    const old = new Database(record.aside, { readonly: true })
    try {
      expect(
        old
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE name = 'fork_bot_group_row_colors'"
          )
          .get()
      ).toEqual({ n: 0 })
    } finally {
      old.close()
    }
  })
})
