// BAD-1336: Program Resume through its real wiring: the restart guard's install (which sets the
// confirm), the live service's hooks and the Pause all switch file. A restart under Pause all keeps
// the command and offers it once the switch is released, naming the pane; under `orca serve` no
// dialog opens and the skip is a trace row. Electron and the trace sink are stand-ins.
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { StandInWindow } from '../unprompted-question/app-window.test-fixture'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

const fakes = vi.hoisted(() => ({
  showMessageBox: vi.fn(),
  trace: vi.fn(),
  /** The label the person presses; a box with no buttons offers only Electron's OK (response 0). */
  press: 'Run'
}))

vi.mock('electron', () => ({
  app: {
    prependListener: vi.fn(),
    on: vi.fn(),
    whenReady: () => new Promise(() => undefined),
    focus: vi.fn(),
    quit: vi.fn(),
    getVersion: () => '1.0.0',
    isPackaged: true
  },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showMessageBox: fakes.showMessageBox },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  powerMonitor: { on: vi.fn() }
}))
// The login shell of whoever runs the test is not started; its PATH holds the stand-in program.
vi.mock('../../shell-environment/hydrate-shell-path', () => ({
  hydrateShellPath: async () => ({ ok: true, segments: [join(dir, 'bin')], failureReason: 'none' })
}))
vi.mock('../../menu/register-app-menu', () => ({ rebuildAppMenu: vi.fn() }))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: fakes.trace
}))

const TAB = 'tab-7'
const LEAF = '0b7f3a52-9c1e-4d7a-8f60-2a4b5c6d7e8f'
const PANE = `${TAB}:${LEAF}`
const LINE = 'cd /work/demo && command pi --session 5f0c1a2b-3d4e-4f50-8a6b-7c8d9e0f1a2b'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'program-resume-live-'))
  setAppEnvironment({
    getPath: () => dir,
    getAppPath: () => dir,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  fakes.press = 'Run'
  // Electron's dialog: (window, options) or (options); the answer is the pressed label's index.
  fakes.showMessageBox.mockReset().mockImplementation(async (first: unknown, second?: unknown) => {
    const options = (second ?? first) as { buttons?: string[] }
    const buttons = options.buttons?.length ? options.buttons : ['OK']
    return { response: Math.max(0, buttons.indexOf(fakes.press)), checkboxChecked: false }
  })
  fakes.trace.mockReset()
  await mkdir(join(dir, 'bin'))
  await writeProgram('#!/bin/sh\necho one\n')
  await announcedEarlier([])
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function writeProgram(text: string): Promise<void> {
  await writeFile(join(dir, 'bin', 'pi'), text)
  await chmod(join(dir, 'bin', 'pi'), 0o755)
}

/** The pane's program announced itself in an earlier app run, which then went down. */
async function announcedEarlier(trusted: unknown[]): Promise<void> {
  await writeFile(
    join(dir, 'fork-program-resume.json'),
    JSON.stringify({
      version: 1,
      records: {
        [PANE]: {
          ptyId: 'pty-1',
          pid: 4242,
          time: 1_795_543_200,
          argv: ['pi', '--session', '5f0c1a2b-3d4e-4f50-8a6b-7c8d9e0f1a2b'],
          cwd: '/work/demo',
          runId: 'earlier-run'
        }
      },
      bindings: {},
      trusted
    })
  )
}

const session: WorkspaceSessionState = {
  activeRepoId: null,
  activeWorktreeId: null,
  activeTabId: null,
  tabsByWorktree: {
    'repo-1::/work/demo': [
      {
        id: TAB,
        ptyId: null,
        worktreeId: 'repo-1::/work/demo',
        title: 'Terminal 2',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }
    ]
  },
  terminalLayoutsByTabId: {
    [TAB]: { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
  }
}

const store = {
  getSettings: () => ({ nativeChatResumeWorkOnRestart: true }),
  getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
  getWorkspaceSession: () => session,
  getWorktreeMeta: () => ({ displayName: 'demo-shop' })
}

/** One app start: the restart guard installs, the runtime settles, the pane gets a fresh shell. */
async function appStart(serve: boolean, window = new StandInWindow(true)) {
  vi.resetModules()
  const { mainProcessState } = await import('../../startup/main-process-state')
  mainProcessState.isServeMode = serve
  const { installForkRestartGuard } = await import('../restart-guard/restart-guard')
  installForkRestartGuard()
  const { registerAppWindow } = await import('../../window/app-window-registry')
  registerAppWindow(window.asWindow(), { kind: 'main', restore: 'own' })
  const live = await import('./program-resume-live')
  const pauseAll = await import('../pause-all/pause-all-state')
  // A start loads the switch before anything gated runs (BAD-1643).
  await pauseAll.refreshForkPauseAll()
  const write = vi.fn(async () => true)
  live.startForkProgramResume({
    parts: { input: { writeTerminalPreviewInput: write }, host: { requireStore: () => store } }
  })
  live.stampForkProgramResumeToken({}, PANE)
  live.forkProgramResumeSpawnCommitted({
    paneKey: PANE,
    ptyId: 'pty-2',
    isReattach: false,
    launches: false
  })
  const prompt = () => live.forkProgramResumeIngest('pty-2', '\x1b]133;A\x07$ ')
  return { write, prompt, pauseAll }
}

async function savedRecord() {
  const text = await readFile(join(dir, 'fork-program-resume.json'), 'utf8').catch(() => '{}')
  return JSON.parse(text).records?.[PANE]
}

describe('Program Resume through its wiring', () => {
  it('keeps a command over restarts under Pause all and offers it, naming the pane, once released', async () => {
    const { writeForkPauseAll } = await import('../pause-all/pause-all-state')
    await writeForkPauseAll(true, { by: 'test' })
    let run = await appStart(false)
    await vi.waitFor(() =>
      expect(fakes.trace).toHaveBeenCalledWith('program_resume_skip', { skip: 'paused' })
    )
    await vi.waitFor(async () => expect((await savedRecord())?.heldByPause).toBe(true))

    // A second restart while still paused: the command is still kept.
    fakes.trace.mockClear()
    run = await appStart(false)
    await vi.waitFor(() =>
      expect(fakes.trace).toHaveBeenCalledWith('program_resume_skip', { skip: 'paused' })
    )
    await vi.waitFor(async () => expect((await savedRecord())?.heldByPause).toBe(true))
    expect(fakes.showMessageBox).not.toHaveBeenCalled()

    run.pauseAll.writeForkPauseAll(false, { by: 'test' })
    await vi.waitFor(() => expect(fakes.showMessageBox).toHaveBeenCalledTimes(1))
    const { detail } = fakes.showMessageBox.mock.calls[0][1]
    expect(detail.split('\n').slice(0, 5)).toEqual([
      'Program: pi',
      'Folder: /work/demo',
      'Pane: demo-shop - Terminal 2',
      '',
      LINE
    ])
    run.prompt()
    await vi.waitFor(() => expect(run.write).toHaveBeenCalledWith('pty-2', `${LINE}\r`))
    await vi.waitFor(async () => expect(await savedRecord()).toBeUndefined())
  })

  // BAD-2106
  it('asks once for a yes from before the file was remembered, then only when the script changed', async () => {
    const restart = async (
      asks: number,
      trusted: Record<string, unknown>[]
    ): Promise<Record<string, unknown>[]> => {
      await announcedEarlier(trusted)
      fakes.showMessageBox.mockClear()
      const run = await appStart(false)
      await vi.waitFor(() => expect(fakes.showMessageBox).toHaveBeenCalledTimes(asks))
      await vi.waitFor(() => {
        run.prompt()
        expect(run.write).toHaveBeenCalledWith('pty-2', `${LINE}\r`)
      })
      expect(fakes.showMessageBox).toHaveBeenCalledTimes(asks)
      const saved = await readFile(join(dir, 'fork-program-resume.json'), 'utf8')
      return JSON.parse(saved).trusted
    }
    const [{ content: _content, ...before }] = await restart(1, [])
    const kept = await restart(1, [before])
    expect(await restart(0, kept)).toEqual(kept)
    await writeProgram('#!/bin/sh\necho two\n')
    const changed = await restart(1, kept)
    expect(changed).toHaveLength(1)
    await restart(0, changed)
  })

  // BAD-2126: with no parent window macOS would stop the whole app until someone answers.
  it('asks nothing on macOS until a window is visible, nor does the pairing question', async () => {
    const realPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      const window = new StandInWindow(false)
      await appStart(false, window)
      const { forkRequirePairingPerson } = await import('../pairing-person/pairing-person-gate')
      const pairing = forkRequirePairingPerson(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a marked agent's ask reads only the caller and, for its notice, the store.
        {
          caller: { kind: 'local-cli' },
          runtime: {
            parts: { host: { requireStore: () => store } }
          }
        } as never,
        'pair-link',
        { agentMarker: 'CLAUDECODE' },
        'Made-up device'
      )
      // Both questions wait on the window.
      await vi.waitFor(() => expect(window.listenerCount('show')).toBe(2))
      expect(fakes.showMessageBox).not.toHaveBeenCalled()

      fakes.press = 'Allow'
      window.show()
      expect(await pairing).toMatchObject({ confirmedByPerson: true })
      await vi.waitFor(() => expect(fakes.showMessageBox).toHaveBeenCalledTimes(2))
      expect(fakes.showMessageBox.mock.calls.map(([parent]) => parent)).toEqual([window, window])
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform })
    }
  })

  it('opens no dialog under orca serve and leaves a trace row instead', async () => {
    const run = await appStart(true)
    await vi.waitFor(() =>
      expect(fakes.trace).toHaveBeenCalledWith('program_resume_skip', { skip: 'no-confirm' })
    )
    expect(fakes.showMessageBox).not.toHaveBeenCalled()
    expect(run.write).not.toHaveBeenCalled()
  })

  // BAD-2056: Don't Run is button 0, so a box that lost its options (one OK, response 0) or a
  // person's Don't Run types nothing, and the command is not offered again.
  it.each(["Don't Run", 'OK'])('types nothing when the person presses %s', async (label) => {
    fakes.press = label
    const run = await appStart(false)
    await vi.waitFor(() => expect(fakes.showMessageBox).toHaveBeenCalledTimes(1))
    run.prompt()
    await vi.waitFor(async () => expect(await savedRecord()).toBeUndefined())
    run.prompt()
    expect(run.write).not.toHaveBeenCalled()
  })
})
