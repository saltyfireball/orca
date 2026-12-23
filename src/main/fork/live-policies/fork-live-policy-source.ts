import { FORK_RELEASE_REPO } from '../../../shared/fork/fork-release-repo'

// BAD-2079: upstream reads its agent state rules and its release asset policies (WSL hosts, the
// emergency update floor) from its own releases every few hours, so upstream could change a fork
// build between fork releases. A fork build reads only the fork's own files, at a path upstream
// merges never write, and caches them under its own names, so a file cached from upstream before
// this change is never read again. With no fork file the copy the build ships is used.

/** The fork's folder in its repository: config/fork-live-policies/<tag>/<file>. */
export const FORK_LIVE_POLICY_DIR = 'config/fork-live-policies'

/** `tag` is upstream's release tag for the file, which already names its channel and engine. */
export function forkLivePolicyUrl(tag: string, fileName: string): string {
  return `https://raw.githubusercontent.com/${FORK_RELEASE_REPO}/main/${FORK_LIVE_POLICY_DIR}/${tag}/${fileName}`
}

export function forkLivePolicyCacheName(upstreamName: string): string {
  return `fork-${upstreamName}`
}
