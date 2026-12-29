// BAD-2131: upstream's recovery and app-was-replaced questions, through the app's own prompt and
// startup code. Electron, the windows and the slow parts of startup are stood in.
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ showMessageBox: vi.fn() }))
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const standInApp = Object.assign(new Emitter(), {
    isPackaged: true,
    getPath: () => '/made-up',
    getAppPath: () => '/made-up',
    getVersion: () => '1.0.0',
    getName: () => 'made-up',
    isReady: () => true,
    quit: () => {}
  })
  return {
    app: standInApp,
    BrowserWindow: { getAllWindows: () => [] },
    BaseWindow: {},
    clipboard: {},
    dialog: { showMessageBox: electron.showMessageBox },
    ipcMain: { on: () => {}, handle: () => {} },
    nativeTheme: {},
    powerMonitor: new Emitter(),
    screen: {},
    shell: {}
  }
})
vi.mock('../../codex/app-server/shared-servers/codex-shared-server-rollout', () => ({
  initializeSharedCodexServerRollout: async () => {}
}))
vi.mock('../../ipc/bun-aot-runtime', () => ({
  prepareBunAotRuntimeForBoot: async () => {},
  startBunAotRuntimeLifecycle: async () => {}
}))
vi.mock('../../system/linux-rttime-limit', () => ({
  shouldLoadRealtimeSchedulingGuard: async () => false
}))
vi.mock('../../core-desktop/desktop-core-composition', () => ({
  composeDesktopCore: async () => {}
}))
vi.mock('../../startup/quit/installed-bundle-replacement', async (original) => ({
  ...(await original<object>()),
  readInstalledBundleChange: async () => ({
    changed: true,
    runningVersion: '1.0.0',
    installedVersion: '1.0.1'
  })
}))

import { isGpuFallbackCrashCandidate } from '../../crash-reporting/recovery/gpu-crash-fallback-decision'
import { initializeReadyRuntimeServices } from '../../startup/main-process-ready-runtime'
import { mainProcessState as state } from '../../startup/main-process-state'
import { showRendererRecoveryPrompt } from '../../startup/main-window/main-window-renderer-recovery-prompt'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { StandInWindow } from './app-window.test-fixture'

const { showMessageBox } = electron

const recovery = (retry: () => void) =>
  ({
    details: { reason: 'crashed', exitCode: 1 },
    webContentsId: 1,
    recentRecoveryCount: 3,
    cause: 'crash-loop',
    retry,
    dismiss: () => {}
  }) as Parameters<typeof showRendererRecoveryPrompt>[0]
const RELOAD = { response: 0, checkboxChecked: false }
const realPlatform = process.platform

const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value })
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function openMainWindow(visible: boolean): StandInWindow {
  const window = new StandInWindow(visible)
  registerAppWindow(window.asWindow(), { kind: 'main', restore: 'own' })
  return window
}

beforeEach(() => {
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '1')
  showMessageBox.mockReset().mockResolvedValue(RELOAD)
  onPlatform('darwin')
})
afterEach(() => {
  onPlatform(realPlatform)
  resetAppWindowRegistryForTests()
  vi.unstubAllEnvs()
})

describe('the page keeps failing to load', () => {
  const crash = (window: StandInWindow) => window.webContents.emit('render-process-gone')

  it('waits on macOS for the hidden window to show, then asks on it', async () => {
    const window = openMainWindow(false)
    crash(window)
    const retry = vi.fn()
    const asked = showRendererRecoveryPrompt(recovery(retry))
    await settle()
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
    window.show()
    await asked
    expect(showMessageBox.mock.calls.map(([parent]) => parent)).toEqual([window])
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('drops the question with the window it was about', async () => {
    const window = openMainWindow(false)
    crash(window)
    const retry = vi.fn()
    const asked = showRendererRecoveryPrompt(recovery(retry))
    await settle()
    window.emit('closed')
    await asked
    openMainWindow(false).show()
    await settle()
    expect(showMessageBox).not.toHaveBeenCalled()
    expect(retry).not.toHaveBeenCalled()
  })

  it('is over once the page loads again, and leaves the next crash able to ask', async () => {
    const window = openMainWindow(false)
    crash(window)
    const retry = vi.fn()
    const asked = showRendererRecoveryPrompt(recovery(retry))
    await settle()
    window.webContents.emit('did-finish-load')
    await asked
    window.show()
    await settle()
    expect(showMessageBox).not.toHaveBeenCalled()
    // The watchdog raises no second question until retry() closes this one.
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('shows a launch window that never painted, so there is something to ask on', async () => {
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
    vi.stubEnv('ORCA_E2E_HEADLESS', '')
    const window = openMainWindow(false)
    crash(window)
    await showRendererRecoveryPrompt(recovery(() => {}))
    expect(showMessageBox.mock.calls.map(([parent]) => parent)).toEqual([window])
  })

  it.each(['linux', 'win32'] as const)('asks at once on %s', async (platform) => {
    onPlatform(platform)
    openMainWindow(false)
    await showRendererRecoveryPrompt(recovery(() => {}))
    expect(showMessageBox.mock.calls.map((call) => call.length)).toEqual([1])
  })
})

describe('the app was replaced on disk', () => {
  /** Runs the app's own startup, then the focus that makes it look at the bundle. */
  async function noticeReplacedApp(window: StandInWindow): Promise<void> {
    app.removeAllListeners()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads only the settings here.
    state.store = { getSettings: () => ({}) } as unknown as typeof state.store
    await initializeReadyRuntimeServices()
    app.emit('browser-window-created', {}, window)
    window.emit('ready-to-show')
    await vi.waitFor(() => expect(app.listenerCount('browser-window-focus')).toBe(1))
    app.emit('browser-window-focus')
    await settle()
  }

  beforeEach(() => showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false }))

  it('waits on macOS for a visible window', async () => {
    const window = openMainWindow(false)
    await noticeReplacedApp(window)
    expect(showMessageBox).not.toHaveBeenCalled()
    window.show()
    await settle()
    expect(showMessageBox.mock.calls.map(([parent]) => parent)).toEqual([window])
  })

  it('asks at once on linux', async () => {
    onPlatform('linux')
    await noticeReplacedApp(openMainWindow(false))
    expect(showMessageBox.mock.calls.map((call) => call.length)).toEqual([1])
  })
})

it('never offers the graphics restart on macOS, so that box needs no wait', () => {
  const crash = { processType: 'GPU', reason: 'crashed' }
  expect(isGpuFallbackCrashCandidate({ ...crash, platform: 'darwin' })).toBe(false)
  expect(isGpuFallbackCrashCandidate({ ...crash, platform: 'win32' })).toBe(true)
})
