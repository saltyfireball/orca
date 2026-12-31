// BAD-2300 (FORK.md "Blackfish Cloud connector"): the GitHub kinds of rule this host's cloud lists
// `triggers.github2` for but does not send. Only Blackfish Cloud says so, by listing each one it sends.
import { forkUnsentGitHubEvents } from '#shared/fork/github-event-features'
import { currentForkCloudProvider } from '../stably-cloud/stably-cloud-source'

/** `features`: the cloud's hello answer; null before it, when no newer kind is taken anyway. */
export function forkHostUnsentGitHubEvents(
  features: ReadonlySet<string> | null | undefined
): readonly string[] {
  return features && currentForkCloudProvider() === 'blackfish'
    ? forkUnsentGitHubEvents(features)
    : []
}
