// The phone's Artifacts library on a computer that publishes to its own share host (FORK.md,
// BAD-2229): the computer names that host in its answer, and only links on it are taken.

const PAGE_ID = /^[A-Za-z0-9_-]{1,128}$/

// The artifact screen answers to any app's link, so a page on a computer's own host opens there only
// once it was opened from that computer's library.
const opened = new Set<string>()

export function noteOpenedArtifact(shareUrl: string): void {
  opened.add(shareUrl)
}

export function wasOpenedFromLibrary(shareUrl: string): boolean {
  return opened.has(shareUrl)
}

/** `value` when it is a plain https origin, else null: a computer's bad word adds no host. */
function httpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('https://')) {
    return null
  }
  try {
    return new URL(value).origin === value ? value : null
  } catch {
    return null
  }
}

/** Whether `shareUrl` is an artifact page on the share host the computer named. */
export function isPageOnNamedShareHost(shareUrl: string, shareOrigin: unknown): boolean {
  const origin = httpsOrigin(shareOrigin)
  const pages = `${origin}/a/`
  return origin !== null && shareUrl.startsWith(pages) && PAGE_ID.test(shareUrl.slice(pages.length))
}
