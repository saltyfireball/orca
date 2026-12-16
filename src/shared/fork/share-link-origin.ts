// Fork (BAD-1895, FORK.md "Blackfish share links and feeds"): the share page links the app writes
// and shows follow the cloud provider: Blackfish's share service (forkCloudServiceUrlFor 'share')
// while it is chosen and configured, upstream's page otherwise, exactly as before.
import { forkCloudProvider, forkCloudServiceUrlFor } from './stably-cloud'

export type ShareLinkKind = 'skills' | 'bots'

const UPSTREAM_SHARE_PAGE_ORIGIN = 'https://app.orca.dev'

/** Blackfish's share origin while Blackfish is the provider and has a domain, else null. */
export function blackfishShareLinkOrigin(settings: unknown): string | null {
  return forkCloudProvider(settings) === 'blackfish'
    ? forkCloudServiceUrlFor(settings, 'share')
    : null
}

/** The host a pasted Blackfish share link may name (the provider's, from settings), or null. */
export function blackfishShareLinkHost(settings: unknown): string | null {
  const origin = blackfishShareLinkOrigin(settings)
  return origin ? new URL(origin).hostname : null
}

/** The share page of `id`, on the provider's share host. */
export function shareLinkFor(settings: unknown, kind: ShareLinkKind, id: string): string {
  const origin = blackfishShareLinkOrigin(settings) ?? UPSTREAM_SHARE_PAGE_ORIGIN
  return `${origin}/${kind}/share/${encodeURIComponent(id)}`
}

/** An example link for a paste field on Blackfish's host, or null to keep upstream's wording. */
export function blackfishShareLinkExample(settings: unknown, kind: ShareLinkKind): string | null {
  const origin = blackfishShareLinkOrigin(settings)
  return origin ? `${origin}/${kind}/share/…` : null
}
