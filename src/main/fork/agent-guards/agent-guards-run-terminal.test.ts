// BAD-2247: a limit that stops an automation's terminal run ends the terminal the run opened itself, so
// what its agent left running there stops too; a reused terminal, or one a person typed in, runs on and
// the record says so. Real process, PTY provider, terminal runtime, guards and automation services and
// Store; only the agent status rows and the pane's agent name are stand-ins.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AutomationService } from '../../automations/automation-service'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { LocalPtyProvider } from '../../providers/local-pty/local-pty-provider'
import { settledWriteStub } from '../../providers/testing/settled-pty-write-stub'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  WORKTREE_ID
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import {
  forkAgentGuardEngine,
  forkAgentGuardEntries,
  forkAgentGuardSetAutomationCap,
  forkAutomationNoteLaunch,
  startForkAgentGuards
} from './agent-guards-service'

const live = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => live.dir, isPackaged: false },
  BrowserWindow: { fromId: () => null },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('../../orca-profiles/profile-storage-paths', async (original) => ({
  ...(await original<object>()),
  getProfileUserDataPath: () => live.dir
}))

const LIMIT_TEXT = 'Stopped: this run passed its time limit of 5 minutes.'
const MINUTE = 60_000
const provider = new LocalPtyProvider()
let store: ReturnType<typeof createStore>
let ptyIds: string[] = []
let files = 0

beforeAll(() => {
  live.dir = mkdtempSync(join(tmpdir(), 'orca-run-terminal-'))
  testState.dir = live.dir
  store = createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'demo', badgeColor: '#fff', addedAt: 1 })
})
beforeEach(() => {
  ptyIds = []
})
afterEach(async () => {
  await forkAgentGuardEngine()?.resume(PANE_KEY)
  for (const id of ptyIds) {
    await provider.shutdown(id, { immediate: true }).catch(() => {})
  }
})
afterAll(async () => {
  await closeTestStores()
  rmSync(live.dir, { recursive: true, force: true })
})

/** A terminal whose program (it takes Esc) left a loop behind that writes a file. */
async function terminalWithLoop() {
  const file = join(live.dir, `loop-${++files}.txt`)
  const spawned = await provider.spawn({ cols: 80, rows: 24, cwd: live.dir, env: {} })
  ptyIds.push(spawned.id)
  provider.write(
    spawned.id,
    `sh -c '(while :; do echo tick >> "${file}"; sleep 0.05; done) & exec cat'\r`
  )
  await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 10_000 })
  let exited = false
  const { runtime } = await createRuntime(null, {
    launchAgent: 'codex',
    foregroundProcess: 'codex'
  })
  const write = vi.fn((_ptyId: string, _data: string) => true)
  const stopAndWait = async (): Promise<boolean> => {
    await provider.shutdown(spawned.id, { immediate: true })
    exited = true
    runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
    return true
  }
  runtime.parts.ptyHost.setPtyController({
    write,
    writeWithSettlement: settledWriteStub(write),
    kill: () => false,
    getForegroundProcess: async () => 'codex',
    listProcesses: async () => (exited ? [] : [{ id: PTY_ID, cwd: live.dir, title: 'codex' }]),
    stopAndWait
  })
  runtime.parts.records.terminalRunFacts.recordSpawnCommit({
    id: PTY_ID,
    incarnationId: 'mailbox-incarnation'
  })
  return {
    runtime,
    /** Whether the loop still writes. */
    grows: async (): Promise<boolean> => {
      const before = statSync(file).size
      // ast-grep-ignore: test-no-real-time-wait -- a real process; nothing signals that its loop stopped.
      await delay(400)
      return statSync(file).size > before
    }
  }
}

type Terminal = Awaited<ReturnType<typeof terminalWithLoop>>

async function guard({ runtime }: Terminal): Promise<void> {
  vi.stubEnv('VITEST', '')
  startForkAgentGuards({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's own parts, with the store the automations live in.
    parts: Object.create(runtime.parts, {
      host: { value: { requireStore: () => store } }
    }) as never
  })
  await vi.waitFor(() => expect(forkAgentGuardEngine()).not.toBeNull(), { timeout: 10_000 })
  vi.unstubAllEnvs()
}

/** A run ten minutes into this terminal, past its limit of five; `earlier` runs used it before. */
async function cutRun(terminal: Terminal, earlier = 0) {
  await guard(terminal)
  // ast-grep-ignore: test-no-wall-clock -- the guard ages the run on the live clock its process runs on.
  const startedAt = Date.now() - 10 * MINUTE
  const automation = store.createAutomation({
    name: 'Nightly tidy',
    prompt: 'Tidy the notes',
    agentId: 'codex',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: WORKTREE_ID,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: startedAt
  })
  const runIn = (at: number, status: 'dispatched' | 'completed'): string => {
    const run = store.parts.automations.createAutomationRun(automation, at, 'scheduled')
    store.parts.automations.updateAutomationRun({
      runId: run.id,
      status,
      sessionKind: 'terminal',
      workspaceId: WORKTREE_ID,
      terminalPaneKey: PANE_KEY,
      terminalPtyId: PTY_ID,
      dispatchedAt: at
    })
    return run.id
  }
  for (let index = earlier; index > 0; index -= 1) {
    runIn(startedAt - index * 60 * MINUTE, 'completed')
  }
  const runId = runIn(startedAt, 'dispatched')
  await forkAgentGuardSetAutomationCap(automation.id, { runMinutes: 5 })
  forkAutomationNoteLaunch(automation.id, { terminalPaneKey: PANE_KEY }, startedAt)
  const engine = forkAgentGuardEngine()!
  engine.noteMeta(PANE_KEY, {
    kind: 'terminal',
    agent: 'codex',
    title: 'Codex',
    worktreeId: WORKTREE_ID
  })
  await engine.checkRun(PANE_KEY, true)
  expect(forkAgentGuardEntries()).toMatchObject([{ state: 'paused', reason: 'time' }])
  // The failure the run's observer reports once the agent is gone or idle.
  await new AutomationService(store).markDispatchResult({
    runId,
    status: 'dispatch_failed',
    error: 'The agent exited.'
  })
  return store.listAutomationRuns(automation.id).find((run) => run.id === runId)!
}

describe.skipIf(process.platform === 'win32')('a terminal run stopped by a limit', () => {
  it('ends the terminal it opened itself, and the loop left in it', async () => {
    const terminal = await terminalWithLoop()
    expect(await terminal.grows()).toBe(true)
    const run = await cutRun(terminal)
    expect(await terminal.grows()).toBe(false)
    expect(run.error).toBe(
      `${LIMIT_TEXT} Orca ended its terminal too; a command it had detached from that terminal may still be running.`
    )
  })

  it('leaves a reused terminal running and says so', async () => {
    const terminal = await terminalWithLoop()
    const run = await cutRun(terminal, 1)
    expect(await terminal.grows()).toBe(true)
    expect(run.error).toBe(
      `${LIMIT_TEXT} Commands it started in the background of its terminal may still be running.`
    )
  })

  it('leaves a terminal a person typed in running', async () => {
    const terminal = await terminalWithLoop()
    terminal.runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'make\r')
    const run = await cutRun(terminal)
    expect(await terminal.grows()).toBe(true)
    expect(run.error).toContain('may still be running')
  })
})
