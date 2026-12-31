import { FORK_RELEASE_REPO } from '../../../shared/fork/fork-release-repo'

// BAD-2050: upstream's Bun runtime rollout policy is read from upstream's repository, so upstream
// could switch the compiled runtime on for fork installs. A fork build reads only the fork's own
// policy files, at a path upstream merges never write, and caches it under its own name so a
// policy cached from upstream before this change is never read again.

/** The cache file stem, distinct from upstream's `bun-aot-policy`. */
export const FORK_BUN_AOT_POLICY_NAME = 'fork-bun-aot-policy'

/** The fork's policy folder in its repository (config/fork-bun-aot-policy/{next,stable}.json). */
export const FORK_BUN_AOT_POLICY_DIR = 'config/fork-bun-aot-policy'

export function forkBunAotPolicyUrl(channel: 'next' | 'stable'): string {
  return `https://raw.githubusercontent.com/${FORK_RELEASE_REPO}/main/${FORK_BUN_AOT_POLICY_DIR}/${channel}.json`
}

/** Upstream's staged helper policy (its JIT terminal host and Mac helpers), kept apart the same way. */
export const FORK_BUN_AOT_STAGED_POLICY_NAME = 'fork-bun-aot-staged-helpers-policy'

export function forkBunAotStagedPolicyUrl(channel: 'next' | 'stable'): string {
  return `https://raw.githubusercontent.com/${FORK_RELEASE_REPO}/main/${FORK_BUN_AOT_POLICY_DIR}/staged-helpers/${channel}.json`
}
