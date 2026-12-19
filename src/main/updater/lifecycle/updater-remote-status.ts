import { app } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  assertExpectedRemoteUpdateVersion,
  type RemoteServerUpdateInstallOptions,
  type RemoteServerUpdateInstallResult,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { hasServeUpdateSupervisor } from '../serve-update-handoff'
import { hasAppImagePathEnvironment } from '../linux-package/appimage-runtime-identity'
import {
  getLinuxPackageType,
  type LinuxPackageType
} from '../linux-package/linux-update-package-type'
// Fork (BAD-1990): the check watch layer keeps the automatic check chain alive and traces it.
import { ForkUpdateCheckWatch } from '../../fork/dev-update/update-check-watch'
import {
  forkRemoteInstallWaiting,
  guardForkRemoteInstall
} from '../../fork/restart-guard/restart-guard-hooks'
import type { UpdateInstallMode, UpdateInstallTrigger } from './updater-state'

export abstract class UpdaterRemoteStatus extends ForkUpdateCheckWatch {
  protected getUpdateStatus(): UpdateStatus {
    return this.currentStatus
  }

  /** The package marker, or null when this process can't install updates itself
   * (distro package, unknown marker, or an unsupervised serve). */
  protected selfInstallablePackageType(): LinuxPackageType | null {
    const linuxPackageType = getLinuxPackageType()
    return this.updateInstallMode === 'unsupported-headless-serve' ||
      linuxPackageType === 'deb' ||
      linuxPackageType === 'rpm' ||
      linuxPackageType === 'unusable'
      ? null
      : linuxPackageType
  }

  protected getRemoteServerUpdateSupport(): RemoteServerUpdateSupport {
    if (!app.isPackaged) {
      return {
        installMode: this.updateInstallMode,
        automatic: false,
        reason: 'unpackaged-build'
      }
    }
    if (!this.autoUpdaterInitialized) {
      return {
        installMode: this.updateInstallMode,
        automatic: false,
        reason: 'updater-unavailable'
      }
    }
    const linuxPackageType = this.selfInstallablePackageType()
    if (
      linuxPackageType === null ||
      // Without $APPIMAGE (e.g. a distro package of the extracted tree) the native updater is
      // inactive: its checks resolve with no result, which clients would read as "up to date".
      (process.platform === 'linux' &&
        linuxPackageType === 'non-root' &&
        !hasAppImagePathEnvironment())
    ) {
      return {
        installMode: this.updateInstallMode,
        automatic: false,
        reason: 'manual-service-update-required'
      }
    }
    return {
      installMode: this.updateInstallMode,
      automatic: true,
      reason: 'available'
    }
  }

  protected getRemoteServerUpdaterSnapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    // Fork (BAD-1246): a paired client follows an install held for busy agents until it runs or stops.
    const installWaiting = forkRemoteInstallWaiting()
    return {
      appVersion: app.getVersion(),
      runtimeId,
      support: this.getRemoteServerUpdateSupport(),
      status: this.getUpdateStatus(),
      ...(installWaiting === undefined ? {} : { installWaiting }),
      installing:
        this.pendingQuitAndInstallTimer !== null ||
        this.quitAndInstallInProgress ||
        this.quittingForUpdate,
      pinnedVersionSupported: true
    }
  }

  protected assertRemoteServerUpdateAvailable(): void {
    if (!this.getRemoteServerUpdateSupport().automatic) {
      throw new Error('remote_update_manual_required')
    }
  }

  protected checkForRemoteServerUpdate(
    runtimeId: string,
    options?: UpdateCheckOptions
  ): RemoteServerUpdaterSnapshot {
    this.assertRemoteServerUpdateAvailable()
    this.assertRemoteUpdaterIdle()
    this.checkForUpdatesFromMenu(options)
    const snapshot = this.getRemoteServerUpdaterSnapshot(runtimeId)
    const targetTag = options?.targetTag?.trim()
    return targetTag ? { ...snapshot, pinnedVersion: normalizeTagToVersion(targetTag) } : snapshot
  }

  protected downloadRemoteServerUpdate(runtimeId: string): RemoteServerUpdaterSnapshot {
    this.assertRemoteServerUpdateAvailable()
    this.assertRemoteUpdaterIdle()
    if (this.currentStatus.state !== 'available') {
      throw new Error('remote_update_not_available')
    }
    this.downloadUpdate()
    return this.getRemoteServerUpdaterSnapshot(runtimeId)
  }

  protected installRemoteServerUpdate(
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ): RemoteServerUpdateInstallResult {
    this.assertRemoteServerUpdateAvailable()
    this.assertRemoteUpdaterIdle()
    if (this.currentStatus.state !== 'downloaded') {
      throw new Error('remote_update_not_downloaded')
    }
    const targetVersion = this.currentStatus.version
    const pendingVersion = this.getPendingInstallVersion()
    assertExpectedRemoteUpdateVersion(options?.expectedVersion, targetVersion, pendingVersion)
    if (this.holdUpdateForTeamPolicy(targetVersion)) {
      throw new Error('remote_update_not_available')
    }
    const result: RemoteServerUpdateInstallResult = {
      accepted: true,
      fromVersion: app.getVersion(),
      targetVersion,
      runtimeId
    }
    // No local window asked, so main must back up editors and save state before the restart.
    // Fork (BAD-1227): it waits for busy chats and terminal agents, as an automatic install does.
    const waiting = guardForkRemoteInstall(() => this.quitAndInstall('remote'))
    return waiting ? { ...result, waiting } : result
  }

  private assertRemoteUpdaterIdle(): void {
    if (
      this.localBuildSelectionInProgress ||
      this.pinnedBuildSelectionInProgress ||
      this.macInstallerStagingVersion !== null ||
      this.currentStatus.state === 'downloading' ||
      this.pendingQuitAndInstallTimer ||
      this.quitAndInstallInProgress
    ) {
      throw new Error(
        translateMain(
          'updates.remoteUpdateBusy',
          'This server is already updating. Check again once it finishes.'
        )
      )
    }
  }

  protected resolveUpdateInstallMode(isServeMode: boolean): UpdateInstallMode {
    if (!isServeMode) {
      return 'interactive'
    }
    return hasServeUpdateSupervisor() ? 'supervised-headless-serve' : 'unsupported-headless-serve'
  }

  protected abstract downloadUpdate(): void
  protected abstract quitAndInstall(trigger: UpdateInstallTrigger): void
}
