// Electron wiring for the restart guard (FORK.md "Restart guard"): before-quit, the restart and
// update IPC handlers, dock progress and the app menu rows.
import {
  app,
  BrowserWindow as ElectronBrowserWindow,
  dialog,
  ipcMain,
  powerMonitor,
  type BrowserWindow,
  type Event,
  type MessageBoxOptions,
  type MessageBoxReturnValue
} from 'electron'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { mainProcessState } from '../../startup/main-process-state'
import { mainWindow } from '../../window/app-window-registry'
import { isProcessQuitRequested } from '../../startup/quit/process-quit-request'
import { quitTeardownStartGate } from '../../startup/quit/quit-teardown-start-gate'
import { translateMain } from '../../i18n/main-i18n'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import type { ForkRestartHeld } from '../../../shared/fork/restart-guard-held'
import type { RemoteServerUpdateInstallWait } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { FORK_UPDATE_INSTALL_WAIT_CHANNELS } from '../../../shared/fork/update-install-wait'
import {
  forkServerUpdateInstallCapMinutes,
  pickForkServerUpdateSettings
} from '../../../shared/fork/server-update'
import { chatSurviveWillSurvive } from '../chat-survive/chat-survive-detach'
import { listBusyChatsFor, listBusyTerminalAgents, type BusyChat } from './busy-chats'
import { recordRestartGuardDecision } from './restart-guard-decision-trace'
import { askBeforeRestart, askWhileWaiting, waitingLabel } from './restart-guard-dialog'
import { askProgramResume } from '../program-resume/program-resume-dialog'
import { setForkProgramResumeConfirm } from '../program-resume/program-resume-live'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'
import { askPairingPerson } from '../pairing-person/pairing-person-dialog'
import { showUnpromptedMessageBox } from '../unprompted-question/unprompted-question'
import { setForkRestartGuardHooks } from './restart-guard-hooks'
import { createSystemShutdownLatch } from './system-shutdown-latch'
import {
  RestartGuard,
  type RestartGuardKind,
  type RestartGuardProgress
} from './restart-guard-machine'
import { createUpdateInstallWait, remoteInstallWaitOf } from './update-install-wait'
import { getLoadedUpdateStatus, isQuittingForUpdate, quitAndInstall } from './updater-slot'

const schedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}
const systemShutdown = createSystemShutdownLatch(schedule)
let guard: RestartGuard | null = null
let menuKey = ''

function liveMainWindow(): BrowserWindow | null {
  const window = mainWindow()
  return window && !window.isDestroyed() ? window : null
}

/** For a quit or restart a person asked for; BAD-2126: with no visible window it blocks the app on
 *  macOS, so a question nobody's click opened uses showUnpromptedMessageBox. */
function showMessageBox(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
  const window = liveMainWindow()
  // A sheet on a hidden window never shows, which would leave the quit held forever.
  return window?.isVisible()
    ? dialog.showMessageBox(window, options)
    : dialog.showMessageBox(options)
}

function logError(error: unknown): void {
  console.error('[restart-guard] failing open', error)
}

const updateWait = createUpdateInstallWait({
  send: (channel, ...args) => liveMainWindow()?.webContents.send(channel, ...args),
  getGuard: () => getGuard(),
  onError: logError
})

/** Reveal the window the sheet sits on, as Quit Completely does; a hidden one never shows it. */
function bringForward(): void {
  const window = liveMainWindow()
  if (window) {
    safelyRevealWindow(window)
  }
  // Background (agent and test) launches must never take focus.
  if (process.platform === 'darwin' && !isBackgroundLaunch()) {
    app.focus({ steal: true })
  }
}

/**
 * BAD-1227: chats whose agent upstream's provider relay hands to the terminal daemon at quit, by
 * upstream's own rule (agentsStoppedByQuit lists the rest, a chat with app-bound grants among them).
 */
function relayKeptChats(
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
): (sessionId: string) => boolean {
  try {
    const stopped = new Set(host.reads.agentsStoppedByQuit().map((chat) => chat.sessionId))
    return (sessionId) => host.reads.agentRunning(sessionId) && !stopped.has(sessionId)
  } catch (error) {
    logError(error)
    return () => false
  }
}

/** BAD-1136: an update install also lists agents working in terminal panes. */
export function readBusyChats(kind: RestartGuardKind): BusyChat[] {
  const host = getStructuredAgentSessionHost()
  const chats = host
    ? listBusyChatsFor(
        kind,
        host.loadedSessionIds().map((id) => host.readStatusSummary(id)),
        chatSurviveWillSurvive,
        relayKeptChats(host)
      )
    : []
  return kind === 'update'
    ? [...chats, ...listBusyTerminalAgents(agentHookServer.getStatusSnapshot())]
    : chats
}

function showProgress(progress: RestartGuardProgress | null): void {
  const window = liveMainWindow()
  if (window) {
    window.setProgressBar(
      progress ? (progress.total - progress.remaining.length) / Math.max(progress.total, 1) : -1
    )
  }
  refreshMenu()
}

function menuItems(): Electron.MenuItemConstructorOptions[] {
  try {
    return buildMenuItems()
  } catch (error) {
    logError(error)
    return []
  }
}

function buildMenuItems(): Electron.MenuItemConstructorOptions[] {
  const current = getGuard()
  const progress = current.getProgress()
  if (progress) {
    return [{ label: `${waitingLabel(progress)}...`, click: () => void current.askAboutWaiting() }]
  }
  if (getLoadedUpdateStatus().state !== 'downloaded' || isQuittingForUpdate()) {
    return []
  }
  return [
    {
      label: translateMain(
        'fork.restartGuard.menu.updateWhenIdle',
        'Update Ready - Restart When Idle'
      ),
      click: () => current.whenIdle('update', quitAndInstall)
    }
  ]
}

function refreshMenu(): void {
  try {
    const progress = guard?.getProgress()
    const key = progress
      ? `wait:${progress.kind}:${progress.total}:${progress.remaining.length}`
      : `update:${getLoadedUpdateStatus().state}:${isQuittingForUpdate()}`
    if (key !== menuKey) {
      menuKey = key
      rebuildAppMenu()
    }
  } catch (error) {
    logError(error)
  }
}

function getGuard(): RestartGuard {
  guard ??= new RestartGuard({
    readBusyChats,
    askBeforeRestart: (kind, chats) => askBeforeRestart(showMessageBox, kind, chats),
    askWhileWaiting: (progress) => askWhileWaiting(showMessageBox, progress),
    bringForward,
    quitApp: () => app.quit(),
    schedule,
    onProgress: (progress) => {
      showProgress(progress)
      updateWait.progressChanged(progress)
    },
    onWaitEnded: updateWait.waitEnded,
    now: () => Date.now(),
    onError: logError,
    onDecision: recordRestartGuardDecision
  })
  return guard
}

/** Call once, before other before-quit listeners are added, so a held quit tears nothing down. */
export function installForkRestartGuard(): void {
  setForkRestartGuardHooks({
    menuItems,
    guardRestart,
    guardUpdateInstall: updateWait.guardInstall,
    guardAutomaticInstall,
    guardRemoteInstall,
    remoteInstallWaiting: () => remoteInstallWaitOf(guard?.getProgress() ?? null),
    resolveRemoteInstallWait,
    onUpdaterStatus: refreshMenu
  })
  registerUpdateInstallWaitIpc()
  // BAD-1230: a restored pane's resume command is confirmed here, the desktop app's own dialog.
  // BAD-1336: never under `orca serve`, which has no window: the offer is skipped and traced.
  if (!mainProcessState.isServeMode) {
    setForkProgramResumeConfirm((offer) => askProgramResume(showUnpromptedMessageBox, offer))
    // BAD-1374: an agent's pairing link or device approval waits for the person here.
    // BAD-1746: with no focused window the question also goes to the phones as a notice.
    setForkPairingPersonConfirm(
      (ask, signal) => askPairingPerson(showUnpromptedMessageBox, ask, signal),
      { windowFocused: () => ElectronBrowserWindow.getFocusedWindow() !== null }
    )
  }
  app.prependListener('before-quit', (event: Event) => {
    try {
      const verdict = getGuard().onBeforeQuit({
        defaultPrevented: event.defaultPrevented,
        systemShutdown: systemShutdown.isSet(),
        committedElsewhere:
          mainProcessState.isServeMode ||
          isProcessQuitRequested() ||
          isQuittingForUpdate() ||
          quitTeardownStartGate.hasStarted()
      })
      if (verdict === 'hold') {
        event.preventDefault()
        // Window close handlers read this to tell a quit from a close.
        mainProcessState.isQuitting = false
      }
    } catch (error) {
      logError(error)
    }
  })
  if (process.platform === 'win32') {
    app.on('browser-window-created', (_event, window) => {
      window.on('query-session-end', systemShutdown.mark)
      window.on('session-end', systemShutdown.mark)
    })
  }
  void app.whenReady().then(() => {
    // macOS logout and shutdown arrive as a native quit; this fires first and lets it through.
    powerMonitor.on('shutdown', systemShutdown.mark)
    powerMonitor.on('resume', systemShutdown.reset)
    // Updater status and wait progress push refreshMenu; focus catches any change made without
    // a status push (such as a cancelled install), before the menu is in front of anyone.
    app.on('browser-window-focus', refreshMenu)
    app.on('did-become-active', refreshMenu)
  })
}

/** Runs the install now when no chat is busy, else when the last busy chat is idle (BAD-945). */
function guardAutomaticInstall(install: () => void): void {
  try {
    getGuard().whenIdle('update', install)
  } catch (error) {
    logError(error)
    install()
  }
}

/**
 * BAD-1227: an install a phone or paired client asks for waits as an automatic one does. A second
 * ask joins the update wait already on; one made while a quit or restart waits, or a guard dialog
 * is open, is refused, so the caller is never told an install is coming that nothing will run.
 */
function guardRemoteInstall(install: () => void): RemoteServerUpdateInstallWait | null {
  let current: RestartGuard
  let result: ReturnType<RestartGuard['whenIdle']>
  try {
    current = getGuard()
    result = current.whenIdle('update', install, 'remote', remoteInstallCapMinutes())
  } catch (error) {
    logError(error)
    install()
    return null
  }
  if (result === 'proceed') {
    return null
  }
  const waiting = remoteInstallWaitOf(current.getProgress())
  if (waiting) {
    return waiting
  }
  throw new Error(
    translateMain(
      'fork.restartGuard.remoteInstallRefused',
      'Orca on this computer is waiting to quit or restart, or asking about it. Try again once it has.'
    )
  )
}

/** BAD-1335: a headless server has no one to press Restart Now, so its remote install is capped. */
function remoteInstallCapMinutes(): number {
  return forkServerUpdateInstallCapMinutes(
    pickForkServerUpdateSettings(mainProcessState.store?.getSettings())
  )
}

/** BAD-1335: Restart Now or Stop Waiting from a phone or paired client. */
function resolveRemoteInstallWait(choice: 'now' | 'stop'): boolean {
  return guard?.resolveRemote(choice) ?? false
}

async function guardRestart(
  kind: RestartGuardKind,
  proceed: () => Promise<void>,
  deferred: () => Promise<void>
): Promise<void | ForkRestartHeld> {
  let result: Awaited<ReturnType<RestartGuard['request']>>
  try {
    result = await getGuard().request(kind, deferred)
  } catch (error) {
    logError(error)
    result = 'proceed'
  }
  if (result === 'proceed') {
    return proceed()
  }
  return { forkRestartHeld: result }
}

/** The update card's wait view and its Restart Now and Stop Waiting buttons (SLRM-1569). */
function registerUpdateInstallWaitIpc(): void {
  const fromMainWindow = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.sender === liveMainWindow()?.webContents
  ipcMain.handle(FORK_UPDATE_INSTALL_WAIT_CHANNELS.get, (event) =>
    fromMainWindow(event) ? updateWait.current() : null
  )
  ipcMain.handle(FORK_UPDATE_INSTALL_WAIT_CHANNELS.now, (event) => {
    if (fromMainWindow(event)) {
      updateWait.installNow()
    }
  })
  ipcMain.handle(FORK_UPDATE_INSTALL_WAIT_CHANNELS.stop, (event) => {
    if (fromMainWindow(event)) {
      updateWait.stopWaiting()
    }
  })
}
