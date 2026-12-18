// BAD-1969 (FORK.md "Screen share mode"): the runs of text screen share mode hides: keys of a known
// shape (BAD-1966's shapes), Orca pairing links' codes, and the value of a link's code, token, key
// or invite parameter (share, guest and pairing links). Shapes only. No lookbehind (BAD-1950).
import { findPastedSecrets } from './pasted-secrets'

export type ScreenShareSecretRange = { start: number; end: number }

// The value after `orca://pair?code=`, and after a secret-named parameter of any link.
const LINK_SECRET =
  /(?:orca:\/\/pair\?code=|[?#&](?:code|token|access_token|auth|key|secret|sig|signature|invite|pair|pairing|grant|otp)=)([A-Za-z0-9._~%+/=-]{6,})/gi

// Past this the text is a log or a file; it is scanned up to here.
const MAX_SCANNED = 256 * 1024

/** Every run of `text` screen share mode hides, in order and not overlapping. */
export function findScreenShareSecrets(text: string): ScreenShareSecretRange[] {
  const scanned = text.length > MAX_SCANNED ? text.slice(0, MAX_SCANNED) : text
  const ranges: ScreenShareSecretRange[] = findPastedSecrets(scanned).map(({ start, end }) => ({
    start,
    end
  }))
  LINK_SECRET.lastIndex = 0
  for (const match of scanned.matchAll(LINK_SECRET)) {
    const value = match[1]!
    const end = match.index! + match[0].length
    ranges.push({ start: end - value.length, end })
  }
  ranges.sort((a, b) => a.start - b.start)
  const merged: ScreenShareSecretRange[] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}
