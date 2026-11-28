// Dev update channel (BAD-905): the step of an update check that pins the feed to a dev build. A
// layer of the updater's class chain so the stock release-feed file carries two lines of it.
import { UpdaterInstallExecution } from '../../updater/lifecycle/updater-install-execution'
import { devBuildDownloadUrl, pickForkDevBuild } from './dev-update-feed'

export abstract class ForkDevUpdatePin extends UpdaterInstallExecution {
  /**
   * 'ready' when the feed is pinned to a dev build, 'not-available' when the check was superseded
   * while the dev list was read, null when the release check goes on as before.
   */
  protected async pinForkDevBuild(
    attemptId: number | null,
    currentVersion: string
  ): Promise<'ready' | 'not-available' | null> {
    const devBuild = await pickForkDevBuild(currentVersion)
    if (attemptId === null || !this.isActiveUpdateCheckAttempt(attemptId)) {
      return 'not-available'
    }
    if (!devBuild) {
      return null
    }
    this.clearPrereleaseFallbackContext()
    this.clearPublishingWindowLastGoodCheck()
    const url = devBuildDownloadUrl(devBuild.tag)
    console.info(`[updater] dev build pinned: current=${currentVersion} → ${url}`)
    this.pinTeamApprovedReleaseFeed(url, undefined, [devBuild.tag])
    return 'ready'
  }
}
