// Dev update channel (BAD-905, FORK.md "Dev build lane"): on the dev channel an update check also
// looks at the fork's dev pre-releases (tag dev-<sha12>, published by config/scripts/fork/dev-build.mjs)
// and pins the newest one when it is newer than the running app and than the newest release.
import { net } from 'electron'
import { parse } from 'yaml'
import { compareVersions, isValidVersion } from '../../updater/releases/updater-fallback'
import { normalizeTagToVersion } from '../../updater/releases/updater-prerelease-feed'
import { fetchLatestStableReleaseTag } from '../../updater/releases/updater-latest-stable-release'
import { FORK_RELEASE_REPO } from '../../../shared/fork/fork-release-repo'
import { FORK_DEV_TAG_RE, forkUpdateChannel } from '../../../shared/fork/update-channel'
import { noteUpdateCheckRequest, traceDevLookupFailure } from './update-check-trace'

const DEV_LIST_URL = `https://api.github.com/repos/${FORK_RELEASE_REPO}/releases?per_page=30`
const FETCH_TIMEOUT_MS = 5000
/** Newest dev releases whose manifest is read: the newest may still be uploading. */
const MAX_MANIFEST_READS = 3
// The fork builds the Mac app only; no other platform has a dev feed.
const MANIFEST_NAME = 'latest-mac.yml'

let readSettings: () => unknown = () => undefined

export function installForkDevUpdateSource(getSettings: () => unknown): void {
  readSettings = getSettings
}

export function forkDevUpdateChannelOn(): boolean {
  return process.platform === 'darwin' && forkUpdateChannelSetting() === 'dev'
}

/** The update channel setting as stored (`dev` counts only on macOS, see forkDevUpdateChannelOn). */
export function forkUpdateChannelSetting(): 'release' | 'dev' {
  return forkUpdateChannel(readSettings())
}

export type ForkDevBuild = { tag: string; version: string }

export function devBuildDownloadUrl(tag: string): string {
  return `https://github.com/${FORK_RELEASE_REPO}/releases/download/${encodeURIComponent(tag)}`
}

type ListedRelease = {
  tag_name?: unknown
  draft?: unknown
  prerelease?: unknown
  published_at?: unknown
}

/** Dev tags of the fork's published dev pre-releases, newest first. */
export function devTagsFromReleaseList(list: unknown): string[] {
  if (!Array.isArray(list)) {
    return []
  }
  return (list as ListedRelease[])
    .filter(
      (release) =>
        release.draft === false &&
        release.prerelease === true &&
        typeof release.tag_name === 'string' &&
        FORK_DEV_TAG_RE.test(release.tag_name)
    )
    .sort(
      (left, right) =>
        Date.parse(String(right.published_at)) - Date.parse(String(left.published_at))
    )
    .map((release) => release.tag_name as string)
}

async function readManifestVersion(tag: string): Promise<string | null> {
  const url = `${devBuildDownloadUrl(tag)}/${MANIFEST_NAME}`
  try {
    const res = await net.fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!res.ok) {
      // A 404 is a build still uploading; any other answer is noted for a failed check's trace.
      noteUpdateCheckRequest('dev-manifest', url, { status: res.status })
      return null
    }
    const version = (parse(await res.text()) as { version?: unknown } | null)?.version
    return typeof version === 'string' && version.trim() ? version.trim() : null
  } catch (error) {
    noteUpdateCheckRequest('dev-manifest', url, { error })
    return null
  }
}

/** The newest dev build whose Mac manifest is published, or null (no list, none, or none ready). */
export async function fetchNewestForkDevBuild(): Promise<ForkDevBuild | null> {
  try {
    const res = await net.fetch(DEV_LIST_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!res.ok) {
      // Unauthenticated, the API answers 60 requests an hour per address; a 403 here is usually that.
      traceDevLookupFailure(DEV_LIST_URL, { status: res.status })
      return null
    }
    for (const tag of devTagsFromReleaseList(await res.json()).slice(0, MAX_MANIFEST_READS)) {
      const version = await readManifestVersion(tag)
      if (version) {
        return { tag, version }
      }
    }
  } catch (error) {
    // A failed dev lookup leaves the release check as it was.
    traceDevLookupFailure(DEV_LIST_URL, { error })
  }
  return null
}

/**
 * The dev build an update check should offer, or null: the dev channel is off, there is none, it is
 * not newer than the running app, or a release is at least as new (a release then wins as usual).
 */
export async function pickForkDevBuild(currentVersion: string): Promise<ForkDevBuild | null> {
  if (!forkDevUpdateChannelOn()) {
    return null
  }
  const dev = await fetchNewestForkDevBuild()
  if (!dev || !isValidVersion(dev.version) || compareVersions(dev.version, currentVersion) <= 0) {
    return null
  }
  // A release held back for the daemon protocol is still the newest release.
  const latest = await fetchLatestStableReleaseTag(currentVersion)
  const stableTag = latest.tag ?? latest.daemonProtocolHeldTag
  if (stableTag && compareVersions(normalizeTagToVersion(stableTag), dev.version) >= 0) {
    return null
  }
  return dev
}
