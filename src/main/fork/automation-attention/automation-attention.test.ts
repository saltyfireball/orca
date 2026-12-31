// BAD-2242: a failed run stays the one the lists speak for while only checks with nothing to do came
// after it. Real Store, run writes and the owner projection the desktop and the phone read.
// BAD-2296: the bot's own Automations tab, on both, reads its rows from the Activity built here.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AutomationRunStatus } from '#shared/automations/history/automation-run'
import { readBotActivity } from '../../bots/work/bot-activity-host'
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

/** A store whose one automation had runs that ended this way, an hour apart. */
function storeAfter(...statuses: AutomationRunStatus[]) {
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
  return store
}

/** The listed run's status and hours since the first. */
function listedAfter(...statuses: AutomationRunStatus[]) {
  const store = storeAfter(...statuses)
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

/** The automation's row on its bot's Automations tab. */
async function tabRowAfter(...statuses: AutomationRunStatus[]) {
  const { automations } = storeAfter(...statuses).parts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activity reads only these fields of a bot that has no work.
  const bot = { id: 'b1', folderWorkspaceId: 'home', name: 'Ada' } as unknown as Bot
  const activity = await readBotActivity(
    {
      bots: () => [bot],
      externalConversations: () => [],
      chatTabs: async () => [],
      statusRows: () => [],
      recordedWorkers: async () => [],
      automations: () =>
        automations
          .listAutomations()
          .map((entry) => ({ ...entry, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) })),
      automationRuns: (ids) => automations.listAutomationRunsByAutomation(ids)
    },
    bot.id
  )
  const row = activity.automations[0]!
  const opened = automations.listAutomationRuns().find((run) => run.id === row.latestRunId)
  return { failing: row.failing, last: row.lastRun?.status, opens: opened?.status }
}

it.each([['skipped_precheck'], ['skipped_missed']] as const)(
  "says on the bot's tab that the run failed when only %s came after it",
  async (quiet) => {
    expect(await tabRowAfter('completed', 'dispatch_failed', quiet, quiet)).toEqual({
      failing: true,
      last: 'dispatch_failed',
      opens: 'dispatch_failed'
    })
  }
)

it.each([
  ['a later run worked', ['dispatch_failed', 'completed', 'skipped_precheck'], 'skipped_precheck'],
  ['a stopped server skipped one', ['completed', 'skipped_unavailable', 'completed'], 'completed'],
  [
    'a check with nothing to do followed that skip',
    ['completed', 'skipped_unavailable', 'skipped_precheck'],
    'skipped_precheck'
  ]
] as const)("shows no failure on the bot's tab when %s", async (_label, statuses, last) => {
  expect(await tabRowAfter(...statuses)).toEqual({ failing: false, last })
})
