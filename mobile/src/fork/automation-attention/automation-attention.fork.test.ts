// BAD-2242: the phone's Needs attention, read from a host's own list reply: a newer host names the
// failed run behind later checks, an older one only the newest run.
import { expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import {
  automationAttentionText,
  automationNeedsAttention
} from '../../automations/automation-attention'
import { automationListSchema } from '../../automations/automation-reply-schema'

vi.mock('expo-localization', () => ({ getLocales: () => [], useLocales: () => [] }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))

const FAILED_AT = new Date(2026, 10, 9, 8, 0).getTime()

function row(usageSummary: object | undefined, enabled = true) {
  const [read] = automationListSchema.parse({
    automations: [
      {
        id: 'a1',
        name: 'Check the queue',
        prompt: 'Check the queue',
        agentId: 'claude',
        projectId: 'r1',
        workspaceMode: 'existing',
        workspaceId: 'w1',
        enabled,
        timezone: 'UTC',
        rrule: 'FREQ=HOURLY',
        dtstart: 0,
        nextRunAt: 0,
        baseBranch: null,
        reuseSession: false,
        precheck: null,
        missedRunGraceMinutes: 0
      }
    ],
    items: [{ automationId: 'a1', selector: { kind: 'self' }, usageSummary }]
  })
  return read!
}

it('says which run failed and when', () => {
  const failed = row({
    lastRunStatus: 'dispatch_failed',
    lastRunAt: FAILED_AT + 90_000,
    lastRunListedAt: FAILED_AT
  })
  expect(automationNeedsAttention(failed)).toBe(true)
  expect(automationAttentionText(failed, translate, 'en-US')?.replaceAll('\u202f', ' ')).toBe(
    'Could not start \u00b7 Nov 9, 2026, 8:00 AM'
  )
})

it('reads an older host, which sends no listed time or no summary at all', () => {
  const older = row({ lastRunStatus: 'dispatch_failed', lastRunAt: FAILED_AT })
  expect(automationAttentionText(older, translate, 'en-US')).toContain('8:00')
  expect(automationNeedsAttention(row(undefined))).toBe(false)
})

it('leaves an automation alone that only skipped, worked or is paused', () => {
  for (const lastRunStatus of ['skipped_precheck', 'skipped_missed', 'completed', 'dispatched']) {
    expect(automationNeedsAttention(row({ lastRunStatus, lastRunAt: FAILED_AT }))).toBe(false)
  }
  expect(automationNeedsAttention(row({ lastRunStatus: 'dispatch_failed' }, false))).toBe(false)
})
