// The upstream hook points. Kept free of app imports so the menu, IPC and updater modules can
// use them without loading the guard (or an import cycle); until it installs they pass through.
import type { ForkRestartHeld } from '../../../shared/fork/restart-guard-held'
import type { RemoteServerUpdateInstallWait } from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RestartGuardKind } from './restart-guard-machine'

export type ForkRestartGuardHooks = {
  menuItems: () => Electron.MenuItemConstructorOptions[]
  guardRestart: (
    kind: RestartGuardKind,
    proceed: () => Promise<void>,
    deferred: () => Promise<void>
  ) => Promise<void | ForkRestartHeld>
  guardUpdateInstall: (install: () => void) => Promise<void>
  /** BAD-945: an install the updater starts by itself runs once no chat is busy. */
  guardAutomaticInstall: (install: () => void) => void
  /** BAD-1227: an install a phone or paired client asks for; returns what it waits on, or null. */
  guardRemoteInstall: (install: () => void) => RemoteServerUpdateInstallWait | null
  /** BAD-1246: the update wait a paired client sees, or null when none holds an install. */
  remoteInstallWaiting: () => RemoteServerUpdateInstallWait | null
  /** BAD-1335: a remote Restart Now or Stop Waiting; false when no update install waits. */
  resolveRemoteInstallWait: (choice: 'now' | 'stop') => boolean
  onUpdaterStatus: () => void
}

let hooks: ForkRestartGuardHooks | null = null

export function setForkRestartGuardHooks(next: ForkRestartGuardHooks): void {
  hooks = next
}

/** App menu rows: "Update Ready - Restart When Idle", or the wait progress. */
export function forkRestartGuardMenuItems(): Electron.MenuItemConstructorOptions[] {
  return hooks?.menuItems() ?? []
}

/**
 * Wraps a renderer restart; resolves a ForkRestartHeld (not an error) when the guard holds it.
 * `deferred` is what runs once a wait finishes, when the renderer is no longer preparing.
 */
export function guardForkRestart(
  kind: RestartGuardKind,
  proceed: () => Promise<void>,
  deferred: () => Promise<void> = proceed
): Promise<void | ForkRestartHeld> {
  return hooks ? hooks.guardRestart(kind, proceed, deferred) : proceed()
}

/** Wraps updater:quitAndInstall; a held install tells the renderer the install was aborted. */
export async function guardForkUpdateInstall(install: () => void): Promise<void> {
  if (hooks) {
    return hooks.guardUpdateInstall(install)
  }
  install()
}

/**
 * Wraps the install an automatic update starts itself (BAD-945): it waits, without a dialog, until
 * no chat is mid-turn, so a download that finishes mid-turn never cuts one.
 */
export function guardForkAutomaticInstall(install: () => void): void {
  if (hooks) {
    hooks.guardAutomaticInstall(install)
    return
  }
  install()
}

/**
 * Wraps the install a phone or paired client asks for over updater.install (BAD-1227): like an
 * automatic install it waits, without a dialog, until no chat is mid-turn and no terminal agent
 * works. Returns what it waits on, for the caller's answer, or null when it installs now.
 */
export function guardForkRemoteInstall(install: () => void): RemoteServerUpdateInstallWait | null {
  if (hooks) {
    return hooks.guardRemoteInstall(install)
  }
  install()
  return null
}

/**
 * BAD-1246: the update install this host holds for busy agents, as updater.getStatus tells a
 * paired client; undefined until the guard installs, so a client never reads it as a cancel.
 */
export function forkRemoteInstallWaiting(): RemoteServerUpdateInstallWait | null | undefined {
  return hooks?.remoteInstallWaiting()
}

/**
 * BAD-1335: Restart Now or Stop Waiting for the update install this host holds, from a phone or
 * paired client (fork.updateInstallWait.resolve). False when none waits.
 */
export function resolveForkRemoteInstallWait(choice: 'now' | 'stop'): boolean {
  return hooks?.resolveRemoteInstallWait(choice) ?? false
}

/** The updater published a new status; the "Update Ready" menu row may change. */
export function notifyForkRestartGuardUpdaterStatus(): void {
  hooks?.onUpdaterStatus()
}

/** Tests that install hooks (BAD-1876) leave the module as an app without the guard finds it. */
export function resetForkRestartGuardHooksForTests(): void {
  hooks = null
}
