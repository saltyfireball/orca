// Pause all (BAD-685): a due automation claims its run, records it as skipped with the pause
// reason in run history, and launches nothing; a person's own Run now is never refused. BAD-2145: the
// same for Pause all, or a spend cap reached, while the run's precheck is still going.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { requestAutomationDispatch } from './automation-dispatch-request'

const pause = vi.hoisted(() => ({ engaged: false, capped: false }))
vi.mock('../../fork/pause-all/pause-all-state', () => ({
  forkPauseAllRefusal: () => (pause.engaged ? 'Paused by pause-all: test' : null)
}))
vi.mock('../../fork/agent-guards/agent-guards-scopes', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkAutomationCapRefusal: (_id: string, trigger: string) =>
    pause.capped && trigger !== 'manual' ? 'Past its daily spend cap: test' : null
}))
vi.mock('../ownership/orcad-fenced-automation', () => ({
  isOrcadFencedAutomation: () => false,
  ORCAD_FENCED_AUTOMATION: 'fenced'
}))
vi.mock('./dispatch-refusal', () => ({
  canDispatchTo: () => true,
  describeOfflineWslRefusal: () => null,
  describeScheduledRefusal: () => null,
  describeStoppedWslDistroRefusal: async () => null
}))

afterEach(() => {
  pause.engaged = false
  pause.capped = false
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the dispatch reads.
const automation = {
  id: 'a1',
  workspaceId: 'w1',
  surface: 'repo',
  prompt: 'Check',
  precheck: { command: 'sleep 30', timeoutSeconds: 60 }
} as unknown as Automation
const target = { ok: true, cwd: '/work', repo: { id: 'r1', path: '/work' } } as never

function rig(trigger: AutomationRun['trigger'], duringPrecheck = () => {}) {
  const run = { id: 'run1', status: 'pending', trigger } as unknown as AutomationRun
  const updates: Record<string, unknown>[] = []
  const launcher = vi.fn(async () => ({ workspaceId: 'w1', terminalSessionId: 'tab-1' }))
  const onRunRefused = vi.fn()
  const ctx = {
    store: {
      listAutomations: () => [automation],
      listAutomationRuns: () => [run],
      flushPendingOrThrowAsync: async () => {}
    },
    runs: {
      updateRun: (update: Record<string, unknown>) => {
        updates.push(update)
        Object.assign(run, update)
        return run
      },
      trackCompletion: () => () => {}
    },
    isActive: () => true,
    launcher: () => launcher,
    botDispatcher: null,
    resolveTarget: () => target,
    onRunRefused,
    runPrecheck: async () => {
      duringPrecheck()
      return { command: 'sleep 30', exitCode: 0, timedOut: false, error: null }
    },
    finishPrecheck: async () => {},
    markDispatchResult: vi.fn(),
    watchRun: vi.fn()
  }
  return { ctx: ctx as never, run, updates, launcher, onRunRefused }
}

describe('automation dispatch while pause-all is engaged', () => {
  it.each(['scheduled', 'event'] as const)(
    'skips a %s run and says why in run history',
    async (trigger) => {
      pause.engaged = true
      const { ctx, run, updates, launcher } = rig(trigger)
      await requestAutomationDispatch(ctx, automation, run, target)
      expect(updates).toHaveLength(1)
      expect(updates[0]).toMatchObject({
        runId: 'run1',
        status: 'skipped_unavailable',
        error: expect.stringContaining('Paused by pause-all')
      })
      expect(launcher).not.toHaveBeenCalled()
    }
  )

  it("never refuses a person's own Run now", async () => {
    pause.engaged = true
    const { ctx, run, updates, launcher } = rig('manual')
    await requestAutomationDispatch(ctx, automation, run, target)
    expect(updates[0]).toMatchObject({ status: 'dispatching' })
    expect(launcher).toHaveBeenCalledTimes(1)
  })

  it('claims a scheduled run as before when nothing is paused', async () => {
    const { ctx, run, updates } = rig('scheduled')
    await requestAutomationDispatch(ctx, automation, run, target)
    expect(updates[0]).toMatchObject({ status: 'dispatching' })
  })

  it.each([
    ['Pause all pressed', () => (pause.engaged = true), 'Paused by pause-all'],
    ['its spend cap reached', () => (pause.capped = true), 'Past its daily spend cap']
  ])('starts no agent with %s during the precheck, and says why', async (_what, engage, why) => {
    const { ctx, run, launcher, onRunRefused } = rig('scheduled', engage)
    await requestAutomationDispatch(ctx, automation, run, target)
    expect(launcher).not.toHaveBeenCalled()
    expect(run.status).toBe('skipped_unavailable')
    expect(run.error).toContain(why)
    expect(onRunRefused).toHaveBeenCalledWith(automation, run.error)
  })

  it('starts the agent after a precheck with nothing held', async () => {
    const { ctx, run, launcher } = rig('scheduled')
    await requestAutomationDispatch(ctx, automation, run, target)
    expect(launcher).toHaveBeenCalledTimes(1)
    expect(run.status).toBe('dispatched')
  })
})
