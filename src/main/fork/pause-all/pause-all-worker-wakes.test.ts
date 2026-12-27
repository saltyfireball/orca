// Pause all over the mail wake of a slept agent (BAD-1378): the real SleptMailboxWake, the real
// orchestration database and the real switch in a temporary data folder. The wake of a sleeper owed
// mail waits while paused, the mail stays unread, and one wake runs at resume-all. The chat worker
// background wakes are read in worker-background-waits.test.ts.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => true
}))

import type { SleepingAgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { SleptMailboxWake } from '../../runtime/orchestration/mailbox/routing/slept-mailbox-wake'
import {
  PAUSE_ALL_STATE_FILE_NAME,
  refreshForkPauseAll,
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from './pause-all-state'
import {
  countForkPauseAllHeldWorkerWakes,
  resetForkPauseAllWorkerWakesForTests
} from './pause-all-worker-wakes'

const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
const record: SleepingAgentSessionRecord = {
  paneKey,
  tabId: 'tab',
  worktreeId: 'folder:workspace',
  agent: 'codex',
  providerSession: { key: 'session_id', id: 'conversation' },
  prompt: 'coordinate',
  state: 'done',
  origin: 'worktree-sleep',
  capturedAt: 1,
  updatedAt: 1
}
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

let db: OrchestrationDb
beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-slept-'))
  resetForkPauseAllCacheForTests()
  resetForkPauseAllWorkerWakesForTests()
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  resetForkPauseAllWorkerWakesForTests()
  resetForkPauseAllCacheForTests()
  db.close()
  rmSync(paths.userData, { recursive: true, force: true })
})

function sleeper() {
  const run = db.runs.createRun({
    objective: 'Coordinate',
    coordinatorHandle: 'term_old',
    coordinatorPaneKey: paneKey
  })
  const wake = vi.fn(async () => true)
  const delivery = new SleptMailboxWake({
    db: () => db,
    record: () => record,
    waiters: () => undefined,
    prepare: async () => {},
    wake
  })
  return { run, mailbox: `run:${run.id}`, wake, delivery }
}

it('wakes a slept agent for mail while the switch is off', async () => {
  const { run, mailbox, wake, delivery } = sleeper()
  db.messages.insertMessage({ runId: run.id, from: 'worker', to: mailbox, subject: 'done' })
  delivery.request(mailbox)
  await settled()
  expect(wake).toHaveBeenCalledTimes(1)
})

it('holds the wake while paused, keeps the mail unread, and wakes once at resume-all', async () => {
  const { run, mailbox, wake, delivery } = sleeper()
  await writeForkPauseAll(true, { by: 'test' })
  const mail = db.messages.insertMessage({
    runId: run.id,
    from: 'worker',
    to: mailbox,
    subject: 'done'
  })
  delivery.request(mailbox)
  delivery.request(mailbox)
  await settled()
  expect(wake).not.toHaveBeenCalled()
  expect(db.inbox.getMessageById(mail.id)?.read).toBe(0)
  expect(countForkPauseAllHeldWorkerWakes()).toBe(1)

  await writeForkPauseAll(false, { by: 'test' })
  await settled()
  expect(wake).toHaveBeenCalledTimes(1)
  expect(countForkPauseAllHeldWorkerWakes()).toBe(0)
})

it('counts an unreadable switch as paused', async () => {
  const { run, mailbox, wake, delivery } = sleeper()
  writeFileSync(join(paths.userData, PAUSE_ALL_STATE_FILE_NAME), '{ broken')
  await refreshForkPauseAll()
  db.messages.insertMessage({ runId: run.id, from: 'worker', to: mailbox, subject: 'done' })
  delivery.request(mailbox)
  await settled()
  expect(wake).not.toHaveBeenCalled()
  await writeForkPauseAll(false, { by: 'test' })
  await settled()
  expect(wake).toHaveBeenCalledTimes(1)
})
