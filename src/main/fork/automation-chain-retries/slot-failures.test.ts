// BAD-2159: a recurring automation whose agent fails to start is tried again up to four times; its
// automation.run_failed rule starts once for the slot, on the last failure or when the tries are given
// up, never five times and never not at all. Through the real service, scheduler passes, store and
// dispatch; only the bot's launch stands in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import type { AutomationCreateInput } from '../../../shared/automations/automation-definition'
import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { bot, storeWith } from '../../automations/automation-launch.test-fixture'
import { AutomationService } from '../../automations/automation-service'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { slotFailures } from './slot-failures'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const MINUTE = 60_000
const HOME = {
  botId: bot.id,
  runsIn: 'chat',
  chat: { sessionId: 'home-chat' },
  resultsTo: 'chat'
} as const
type Outcome = 'starts' | 'transient' | 'permanent'

/** A daily job whose launches end as `outcomeOf` says, by attempt number, and a job on its failure and
 *  one on its success. */
async function chained(
  outcomeOf: (attempt: number) => Outcome,
  input: Partial<AutomationCreateInput> = {}
) {
  const { store, automation } = await storeWith({
    rrule: '0 9 * * *',
    timezoneExplicit: true,
    bot: HOME,
    ...input
  })
  const listener = (event: 'run_failed' | 'run_succeeded') =>
    store.createAutomation({
      name: event,
      prompt: 'Look at it.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      bot: HOME,
      ...EVENT_ONLY_SCHEDULE,
      on: [{ id: event, source: 'automation', event, automation: [automation.id] }]
    }).id
  const [failed, succeeded] = [listener('run_failed'), listener('run_succeeded')]
  const slot = automation.once?.by ?? automation.nextRunAt
  const spread = automation.once
    ? 0
    : store.parts.automations.getAutomationScheduleSpreadMs(automation, slot)
  vi.setSystemTime(slot + spread - MINUTE)
  let attempts = 0
  const makeService = () =>
    new AutomationService(store, {
      botDispatcher: async ({ automation: { id } }) => {
        const outcome = id === automation.id ? outcomeOf(++attempts) : 'starts'
        return {
          sessionKind: 'chat',
          chatSessionId: 'home-chat',
          workspaceId: 'f1',
          terminalSessionId: null,
          completion: Promise.resolve(
            outcome === 'starts'
              ? { status: 'completed' as const }
              : {
                  status: 'dispatch_failed' as const,
                  error: "Claude couldn't start.",
                  notStarted: true as const,
                  ...(outcome === 'transient' ? { retryableStartFailure: true as const } : {})
                }
          )
        }
      }
    })
  let service = makeService()
  const settled = async () => {
    await vi.waitFor(
      () =>
        expect(
          store.listAutomationRuns().every((run) => isFinalAutomationRunStatus(run.status))
        ).toBe(true),
      { timeout: 10_000 }
    )
    // The kept record is written to disk, outside fake time.
    await slotFailures.update((records) => records)
  }
  const runFor = async (minutes: number) => {
    service.start()
    for (let elapsed = 0; elapsed < minutes; elapsed += 1) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      await settled()
    }
  }
  return {
    store,
    automation,
    runFor,
    settled,
    attempts: () => attempts,
    runNow: () => service.runNow(automation.id),
    stop: () => service.stop(),
    restart: () => {
      service.stop()
      slotFailures.reopenForTests()
      service = makeService()
    },
    /** How often each rule's automation started. */
    heard: () => ({
      failed: store.listAutomationRuns(failed).length,
      succeeded: store.listAutomationRuns(succeeded).length
    }),
    failedRuns: () => store.listAutomationRuns(failed)
  }
}

const NOTHING = { failed: 0, succeeded: 0 }
const ONCE = { failed: 1, succeeded: 0 }

describe('the run_failed rules of a slot whose agent fails to start', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-slot-failures-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    vi.setSystemTime(new Date('2026-12-09T00:00:00Z'))
  })
  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('start once, after the fifth and last try, over a restart between two tries', async () => {
    const h = await chained(() => 'transient')
    await h.runFor(12)
    expect(h.attempts()).toBe(3)
    expect(h.heard()).toEqual(NOTHING)
    h.restart()
    await h.runFor(90)
    h.stop()
    expect(h.attempts()).toBe(5)
    expect(h.heard()).toEqual(ONCE)
    const last = h.store
      .listAutomationRuns(h.automation.id)
      .reduce((latest, run) => (run.createdAt > latest.createdAt ? run : latest))
    expect(h.failedRuns()[0]?.event?.chain?.runId).toBe(last.id)
  })

  it('do not start when a retry works, and the run_succeeded rule does', async () => {
    const h = await chained((attempt) => (attempt < 3 ? 'transient' : 'starts'))
    await h.runFor(60)
    h.stop()
    expect(h.attempts()).toBe(3)
    expect(h.heard()).toEqual({ failed: 0, succeeded: 1 })
  })

  it('start at once on a failure that is not tried again, the first or a later one', async () => {
    const first = await chained(() => 'permanent')
    await first.runFor(2)
    expect(first.heard()).toEqual(ONCE)
    await first.runFor(30)
    first.stop()
    expect(first.heard()).toEqual(ONCE)
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-slot-failures-'))

    vi.setSystemTime(new Date('2026-12-09T00:00:00Z'))
    const later = await chained((attempt) => (attempt === 1 ? 'transient' : 'permanent'))
    await later.runFor(30)
    later.stop()
    expect(later.attempts()).toBe(2)
    expect(later.heard()).toEqual(ONCE)
  })

  it('start once at a manual run that fails to start, which is never tried again', async () => {
    const h = await chained(() => 'transient')
    await h.runNow()
    await vi.waitFor(() => expect(h.heard()).toEqual(ONCE))
  })

  it.each([
    ['grace passes', { missedRunGraceMinutes: 10 }, null, 3],
    ['the next slot comes', { rrule: '0,20 9 * * *' }, null, 3],
    ['it is switched off', {}, 'off', 1],
    ["a person's Run now did the job", {}, 'run-now', 2]
  ] as const)('start once when %s', async (_name, input, by, tries) => {
    const slotTries = by === 'run-now' ? 1 : tries
    const h = await chained((attempt) => (attempt <= slotTries ? 'transient' : 'starts'), input)
    await h.runFor(1)
    expect(h.heard()).toEqual(NOTHING)
    if (by === 'off') {
      h.store.updateAutomation(h.automation.id, { enabled: false })
    } else if (by === 'run-now') {
      await h.runNow()
      await h.settled()
    }
    await h.runFor(40)
    expect(h.heard().failed).toBe(1)
    if (by === 'off') {
      // Switched on again, the slot may be tried once more; its rules have heard.
      h.store.updateAutomation(h.automation.id, { enabled: true })
      await h.runFor(10)
      expect(h.heard().failed).toBe(1)
    }
    h.stop()
  })

  it("start once for a one-time wait's failed tries", async () => {
    const by = Date.UTC(2026, 11, 9, 10)
    const h = await chained(() => 'transient', { ...EVENT_ONLY_SCHEDULE, once: { by } })
    await h.runFor(3)
    expect(h.heard()).toEqual(NOTHING)
    await h.runFor(90)
    h.stop()
    expect(h.attempts()).toBe(5)
    expect(h.heard()).toEqual(ONCE)
  })
})
