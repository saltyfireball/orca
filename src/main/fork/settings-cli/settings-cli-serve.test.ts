// BAD-1977: a desktop app started with --serve opens no window, so the window's core handlers
// (and with them `settings:set`) never registered and every `orca settings set` that changed a
// value failed. This drives the real serve launch (`launchServeMode`, its services stubbed) and
// then the real `fork.settings.update` RPC method, which writes through the real `settings:set`
// handler: a change is stored, and a key only the host writes (BAD-1964) is not.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserWindowGetAllWindowsMock,
  confirmBrowserPasswordOwnerMock,
  sanitizeDirectoryMock
} from '../../ipc/settings/testing/settings-ipc-test-fixture'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { ForkSettingsUpdateResult } from '../../../shared/fork/settings-wire'
import type { launchServeMode as LaunchServeMode } from '../../startup/runtime-startup/launch-serve-mode'
import { withFlatParts } from '../flat-runtime.test-fixture'
import type { FORK_SETTINGS_METHODS as ForkSettingsMethods } from '../../runtime/rpc/methods/fork/fork-settings'

const { state } = vi.hoisted(() => ({
  state: {
    store: null as unknown,
    agentAwakeService: null,
    nativeSettings: {},
    headlessBrowserDisplayAvailable: false,
    initialProxyApplicationReady: Promise.resolve(),
    managedWslCliStartupBarrierReady: Promise.resolve(),
    managedWslCliReconciliationStatus: 'done',
    localPtyStartupReady: Promise.resolve(),
    localPtyProviderStartupReady: Promise.resolve(),
    core: { automations: { start: () => {} }, codexRuntimeHome: null, claudeRuntimeAuth: null }
  }
}))

vi.mock('../../startup/main-process-state', () => ({ mainProcessState: state }))
// The serve launch's own services: none of them touches settings.
vi.mock('../../runtime/terminal/adoption/unshown-live-terminal-placement', () => ({
  placeUnshownLiveTerminalsBestEffort: async () => {}
}))
vi.mock('../../ipc/pty/register-headless-runtime', () => ({
  registerHeadlessPtyRuntime: async () => {}
}))
vi.mock('../../runtime/session-graph/headless-runtime-graph', () => ({
  publishHeadlessRuntimeGraph: () => {}
}))
vi.mock('../../browser/backends/offscreen-browser-backend', () => ({
  OffscreenBrowserBackend: class {}
}))
vi.mock('../../browser/backends/offscreen-page-idle-freeing', () => ({
  memorySaverIdleMs: () => 0
}))
vi.mock('../../browser/guest-lifecycle/manager/browser-manager', () => ({ browserManager: {} }))
vi.mock('../../browser/browser-team-policy', () => ({
  setAgentBrowserUseEnabledResolver: () => {}
}))
vi.mock('../../gitea/auth-config', () => ({ setGiteaApiBaseUrlResolver: () => {} }))
vi.mock('../../startup/cloud-startup/main-process-relay-startup', () => ({
  startMainProcessRelayService: () => {}
}))
vi.mock('../../startup/serve-launch/main-process-serve', () => ({
  printServeReady: async () => {}
}))
vi.mock('../../startup/pty-startup/main-process-pty-startup', () => ({
  handleCodexHomePtySpawned: () => {},
  handlePtyExit: () => {}
}))
vi.mock('../../startup/agent-accounts/codex-launch-preparation', () => ({
  prepareCodexRuntimeHomeForLaunch: () => {}
}))
vi.mock('../../startup/agent-accounts/codex-session-resume-launch', () => ({
  prepareCodexSessionResumeForLaunch: () => {}
}))
vi.mock('../../startup/serve-launch/serve-quit-handling', () => ({
  installServeQuitHandling: () => {}
}))
vi.mock('../../startup/serve-launch/headless-serve-ssh-registration', () => ({
  registerHeadlessServeSshHandlers: async () => {}
}))
vi.mock('../../startup/serve-launch/serve-cli-registration', () => ({
  registerCliForHeadlessServe: async () => {}
}))
vi.mock('../../pty/history/terminal-history-deletion', () => ({
  scheduleAllPendingHistoryTreeRemovals: async () => {}
}))
vi.mock('../../startup/cloud-startup/main-process-push-startup', () => ({
  startDesktopPushService: () => {}
}))
vi.mock('../../startup/cloud-startup/main-process-connector-startup', () => ({
  connectMainProcessConnectorCloud: () => {}
}))
vi.mock('../../diagnostics/startup-diagnostics', () => ({ logStartupMilestone: () => {} }))
vi.mock('../../updater/lifecycle/main-window-updater', () => ({
  setupHeadlessServeAutoUpdater: () => {}
}))
vi.mock('../../core-desktop/update-restart-preservation', () => ({
  preserveStateBeforeUpdateRestart: async () => {}
}))
vi.mock('../../startup/agent-accounts/agent-launch-record-warmup', () => ({
  scheduleAgentLaunchRecordWarmup: () => {}
}))
vi.mock('../../server/serve-stdout-boundary', () => ({
  emitServeBrowserIdentityActionLine: () => {}
}))
vi.mock('../../browser/identity/mode/browser-identity-mode-store', () => ({
  getBrowserIdentityModeStatus: () => ({})
}))
vi.mock('../../startup/runtime-startup/chat-journal-startup', () => ({
  chatJournalHostServing: () => {}
}))
vi.mock('../../startup/serve-launch/e2e-headless-serve-without-browser', () => ({
  e2eHeadlessServeWithoutBrowser: () => true
}))
vi.mock('../../startup/runtime-startup/runtime-launch-activation', () => ({
  settleDesktopActivation: () => {}
}))
vi.mock('../../ipc/runtime-environments/runtime-environments', () => ({
  startSavedRuntimeEnvironments: async () => {}
}))
vi.mock('../../runtime/events/repos-changed-notification', () => ({
  setRepoRemoteClientNotifier: () => {}
}))
vi.mock('../../ipc/worktrees/listing/lazy-folder-repo-git-upgrade', () => ({
  startLazyFolderRepoGitUpgradeWatch: () => {}
}))

type Settings = Record<string, unknown>

function memoryStore(start: Settings) {
  let settings: Settings = { ...start }
  return {
    getSettings: () => settings,
    updateSettings: (updates: Settings) => {
      settings = { ...settings, ...updates }
      return settings
    },
    updateSettingsAndFlush: async (updates: Settings) => {
      settings = { ...settings, ...updates }
      return settings
    },
    onSettingsChanged: () => () => {},
    getGitHubCache: () => ({}),
    setGitHubCache: () => {}
  }
}

// Fresh modules: a shared test worker may already hold another file's captured handler.
let launchServeMode: typeof LaunchServeMode
let update: (typeof ForkSettingsMethods)[number]
beforeAll(async () => {
  vi.resetModules()
  ;({ launchServeMode } = await import('../../startup/runtime-startup/launch-serve-mode'))
  const { FORK_SETTINGS_METHODS } = await import('../../runtime/rpc/methods/fork/fork-settings')
  update = FORK_SETTINGS_METHODS.find((method) => method.name === 'fork.settings.update')!
})
const runtime = withFlatParts({
  refreshRestoredOrchestrationAuthority: async () => {},
  reconcileLegacyWorkerTerminals: async () => {},
  startupWorkerAuthority: { finish: () => {} },
  reportWorkerStopsAcrossRestartOnce: async () => {}
})
const rpc = { start: async () => {} }

async function settingsSet(
  store: ReturnType<typeof memoryStore>,
  set: Settings
): Promise<ForkSettingsUpdateResult> {
  const ctx = { runtime: withFlatParts({ requireStore: () => store }) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime.parts.host.requireStore and, for a key that limits agents, the caller; fork.settings.update returns an update result.
  return (await update.handler({ set } as never, ctx as never)) as ForkSettingsUpdateResult
}

describe('orca settings on a desktop app started with --serve', () => {
  const floor = Date.now() + 3_600_000
  const store = memoryStore({
    ...getDefaultSettings('/home/someone'),
    accountFallbackCooldowns: { claude: { 'acct-a': floor } }
  })

  beforeEach(() => {
    confirmBrowserPasswordOwnerMock.mockReset().mockResolvedValue(true)
    sanitizeDirectoryMock.mockReset().mockResolvedValue('')
    browserWindowGetAllWindowsMock.mockReset().mockReturnValue([])
  })

  it('has no settings handler before the serve launch, as before the fix', async () => {
    const next = Number(store.getSettings().terminalFontSize) + 3
    await expect(settingsSet(store, { terminalFontSize: next })).rejects.toThrow(
      /not finished starting/
    )
  })

  it('applies a change once the serve launch has run, with no window open', async () => {
    state.store = store
    await launchServeMode(runtime as never, rpc as never, {} as never)
    const next = Number(store.getSettings().terminalFontSize) + 3
    const result = await settingsSet(store, { terminalFontSize: next })
    expect(result.applied).toBe(true)
    expect(store.getSettings().terminalFontSize).toBe(next)
  })

  it('keeps a key only the host writes, as the desktop handler does (BAD-1964)', async () => {
    const result = await settingsSet(store, { accountFallbackCooldowns: {} })
    expect(store.getSettings().accountFallbackCooldowns).toEqual({ claude: { 'acct-a': floor } })
    expect(result.changes).toEqual([
      expect.objectContaining({
        key: 'accountFallbackCooldowns',
        note: 'the app kept the old value'
      })
    ])
  })
})
