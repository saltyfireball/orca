// BAD-1645: a Task's launch (its profile, mode, account and MCP profile) is kept in memory and written
// through the fork tables worker to the orchestration file. A start answers only once the launch is
// on disk, so a retry or follow-up after a restart starts the same way and never wider.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import {
  forkReadTaskLaunch,
  forkStoreTaskProfilePreamble,
  forkTaskLaunchesReady,
  forkTaskLaunchesSaved,
  resetForkTaskProfilePreamblesForTests,
  type ForkTaskLaunch
} from './agent-profile-task-store'

const handle = { dispatches: { getDispatchContextById: () => null } }
const LAUNCH: ForkTaskLaunch = {
  profile: 'reviewer',
  preamble: 'You review code.',
  agent: 'claude',
  permissionMode: 'accept-edits',
  account: 'acct-7',
  mcpProfile: 'review-tools'
}

let dir = ''
let db: OrchestrationDb
let tables: ForkTablesTestHost

beforeEach(async () => {
  resetForkTaskProfilePreamblesForTests()
  dir = mkdtempSync(join(tmpdir(), 'task-launch-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  tables = await installForkTablesForTest(join(dir, 'orchestration.db'))
})

afterEach(() => {
  tables.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps the launch on disk, naming the account by id, and a restart reads it back', async () => {
  forkStoreTaskProfilePreamble(handle, 'task-a', LAUNCH, undefined)
  await forkTaskLaunchesSaved()
  expect(
    db.db.prepare('SELECT * FROM fork_task_agent_profiles WHERE task_id = ?').get('task-a')
  ).toEqual({
    task_id: 'task-a',
    profile: 'reviewer',
    preamble: 'You review code.',
    agent: 'claude',
    permission_mode: 'accept-edits',
    account: 'acct-7',
    mcp_profile: 'review-tools'
  })
  await tables.restart()
  expect(forkReadTaskLaunch(handle, 'task-a')).toEqual(LAUNCH)
})

it('a start does not answer before its launch lands, and a crash then keeps none', async () => {
  tables.hangOn.add('taskLaunches.save')
  forkStoreTaskProfilePreamble(handle, 'task-b', LAUNCH, undefined)
  let saved = false
  void forkTaskLaunchesSaved().then(() => (saved = true))
  // The start reads its own launch at once.
  expect(forkReadTaskLaunch(handle, 'task-b')).toEqual(LAUNCH)
  // The save is in the worker's hands and will never land: nothing behind it has answered.
  await vi.waitFor(() => expect(tables.hung).toContain('taskLaunches.save'))
  expect(saved).toBe(false)
  await tables.crash()
  expect(forkReadTaskLaunch(handle, 'task-b')).toBeNull()
})

it('refuses a start while the launches on disk cannot be read, and reads them once they can', async () => {
  forkStoreTaskProfilePreamble(handle, 'task-c', LAUNCH, undefined)
  await forkTaskLaunchesSaved()
  await tables.crash(['taskLaunches.load'])
  await expect(forkTaskLaunchesReady()).rejects.toThrow(/could not be read/)
  expect(forkReadTaskLaunch(handle, 'task-c')).toBeNull()
  tables.crashOn.clear()
  await forkTaskLaunchesReady()
  expect(forkReadTaskLaunch(handle, 'task-c')).toEqual(LAUNCH)
})
