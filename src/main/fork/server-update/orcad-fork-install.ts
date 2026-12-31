// BAD-1876 (FORK.md "A supervised Linux server's own updater"): the hooks orcad-remote-updater.ts
// calls, kept here so its own lines stay one-line hooks. Keep electron out of this file.
import type {
  RemoteServerUpdateInstallWait,
  RemoteServerUpdaterSnapshot
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  resolveOrcadReleaseTarget,
  type OrcadReleaseResolution
} from '../../orcad/updates/orcad-release-source'
import {
  forkRemoteInstallWaiting,
  guardForkRemoteInstall
} from '../restart-guard/restart-guard-hooks'
import type { OrcadRemoteUpdaterController } from '../../orcad/updates/orcad-remote-updater-eligibility'
import { forkOrcadNoPackageStatus, forkOrcadReleaseResolver } from './orcad-fork-release'

/** The default resolver: only a fork release is ever offered. */
export const forkResolveOrcadRelease = forkOrcadReleaseResolver(resolveOrcadReleaseTarget)

/** What a check that found nothing newer to install says (orcad-release-check.ts). */
export function forkOrcadNotAvailableStatus(
  targetTag: string | undefined,
  resolved: OrcadReleaseResolution,
  currentVersion: string
): UpdateStatus {
  return (
    forkOrcadNoPackageStatus(targetTag, resolved, currentVersion) ?? {
      state: 'not-available',
      userInitiated: true
    }
  )
}

/** The snapshot's install held for chats, absent until the hooks are installed (getSnapshot). */
export function forkOrcadInstallWaiting(): {
  installWaiting?: RemoteServerUpdateInstallWait | null
} {
  const waiting = forkRemoteInstallWaiting()
  return waiting === undefined ? {} : { installWaiting: waiting }
}

type Install = OrcadRemoteUpdaterController['install']

/**
 * The controller's install, through the desktop's remote-install hook: it runs now when no chat
 * is mid-turn (and answers as it does), or waits and answers what it waits on. A held install
 * runs the whole install again when the wait ends, so its own checks (still the staged download,
 * nothing else running) decide then; a refusal lands in the status as any failed install does.
 */
export function forkOrcadHeldInstall(
  snapshot: (runtimeId: string) => RemoteServerUpdaterSnapshot,
  install: Install
): Install {
  return async (runtimeId, options) => {
    const { appVersion, status } = snapshot(runtimeId)
    const target =
      status.state === 'downloaded' && !status.installing
        ? status.version
        : status.state === 'error' && status.failurePhase === 'install'
          ? status.version
          : undefined
    const expected = options?.expectedVersion?.trim()
    if (target === undefined || (expected !== undefined && expected !== target)) {
      // Not installable as asked: the install refuses it itself.
      return install(runtimeId, options)
    }
    let deferred = false
    let now: ReturnType<Install> | undefined
    const waiting = guardForkRemoteInstall(() => {
      if (!deferred) {
        now = install(runtimeId, options)
        return
      }
      void install(runtimeId, options).catch((error: unknown) => {
        console.warn('[server-update] a held update install did not run', error)
      })
    })
    deferred = true
    if (!waiting) {
      return now ?? install(runtimeId, options)
    }
    return { accepted: true, fromVersion: appVersion, targetVersion: target, runtimeId, waiting }
  }
}
