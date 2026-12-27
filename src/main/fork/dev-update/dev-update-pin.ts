// Dev update channel (BAD-905): the step of an update check that pins the feed to a dev build,
// called by ReleaseFeedPin.pinDefault ahead of the release feed.
import type { UpdateCheckRun } from '../../updater/checks/update-check-run'
import type { TeamUpdateRules } from '../../updater/lifecycle/team-update-rules'
import { devBuildDownloadUrl, pickForkDevBuild } from './dev-update-feed'

/**
 * 'ready' when the feed is pinned to a dev build, 'not-available' when the check was superseded
 * while the dev list was read, null when the release check goes on as before.
 */
export async function pinForkDevBuild(
  updater: {
    check: Pick<UpdateCheckRun, 'attempts' | 'clearFeedFallbacks'>
    teamRules: Pick<TeamUpdateRules, 'pinApprovedFeed'>
  },
  attemptId: number | null,
  currentVersion: string
): Promise<'ready' | 'not-available' | null> {
  const devBuild = await pickForkDevBuild(currentVersion)
  if (attemptId === null || !updater.check.attempts.isActive(attemptId)) {
    return 'not-available'
  }
  if (!devBuild) {
    return null
  }
  updater.check.clearFeedFallbacks()
  const url = devBuildDownloadUrl(devBuild.tag)
  console.info(`[updater] dev build pinned: current=${currentVersion} -> ${url}`)
  updater.teamRules.pinApprovedFeed(url, undefined, [devBuild.tag])
  return 'ready'
}
