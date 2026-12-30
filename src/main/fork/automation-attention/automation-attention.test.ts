// BAD-2242: a failed run stays the one the lists speak for while only checks with nothing to do came
// after it. Real Store, run writes and the owner projection the desktop and the phone read.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationRunStatus } from '#shared/automations/history/automation-run'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const START = Date.UTC(2026, 10, 9, 8)
const HOUR = 60 * 60_000

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-attention-'))
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(async () => {
  await closeTestStores()
  vi.useRealTimers()
  rmSync(testState.dir, { recursive: true, force: true })
})

/** The listed run's status and hours since the first, after runs ended this way an hour apart. */
function listedAfter(...statuses: AutomationRunStatus[]) {
  vi.setSystemTime(START)
  const store = createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'demo', badgeColor: '#fff', addedAt: 1 })
  const automation = store.createAutomation({
    name: 'Check the queue',
    prompt: 'Check the queue',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: 'FREQ=HOURLY;BYMINUTE=0',
    dtstart: START
  })
  statuses.forEach((status, index) => {
    const at = START + index * HOUR
    vi.setSystemTime(at)
    const run = store.parts.automations.createAutomationRun(automation, at, 'scheduled')
    store.parts.automations.updateAutomationRun({ runId: run.id, status, error: null })
  })
  const summary = store.listAutomationsForScope().items[0]?.usageSummary
  return [
    summary?.lastRunStatus,
    summary?.lastRunListedAt == null ? null : (summary.lastRunListedAt - START) / HOUR
  ]
}

it.each([
  ['a check with nothing to do', ['dispatch_failed', 'skipped_precheck', 'skipped_precheck'], 0],
  ['a missed time', ['completed', 'dispatch_failed', 'skipped_missed'], 1]
] as const)('keeps a failed run listed after %s', (_label, statuses, hour) => {
  expect(listedAfter(...statuses)).toEqual(['dispatch_failed', hour])
})

it.each([
  ['a later run worked', ['dispatch_failed', 'completed'], ['completed', 1]],
  [
    'a later run worked, then a check had nothing to do',
    ['dispatch_failed', 'completed', 'skipped_precheck'],
    ['skipped_precheck', 2]
  ],
  [
    'a later run is still working',
    ['dispatch_failed', 'dispatched', 'skipped_precheck'],
    ['skipped_precheck', 2]
  ],
  ['every run was skipped', ['skipped_missed', 'skipped_precheck'], ['skipped_precheck', 1]]
] as const)('lists the newest run when %s', (_label, statuses, listed) => {
  expect(listedAfter(...statuses)).toEqual(listed)
})
