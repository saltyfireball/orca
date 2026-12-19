// Blackfish branding (BAD-1950, FORK.md "Blackfish everywhere the product is named"):
// the one brand name and the upstream credit. Upstream names the product "Orca" in ~2,000 catalog
// strings and many literals; forkBrandText rewrites the product name at display time instead of
// editing those strings, so an upstream merge keeps every new string branded with no catalog edit.
// Never rewritten: the `orca` command, ORCA_* variables and identifiers (all case-sensitive misses),
// "Orca Fork" (the data folder), "stock/upstream Orca" (the upstream app), and while the cloud
// provider is upstream's, its service names ("Orca Cloud", "Orca account", "Orca Relay", "Orca Mobile").
import type { ForkCloudProvider } from '../stably-cloud'

/** The product name a person sees (also productName in the builder overlay). */
export const FORK_BRAND_NAME = 'Blackfish'
declare const BLACKFISH_COMPANY_NAME: string | undefined
declare const BLACKFISH_COMPANY_URL: string | undefined

let companyForTests: string | null | undefined
let companyUrlForTests: string | null | undefined

/** Tests stand in a made-up maker; undefined goes back to the build's. */
export function setForkBrandCompanyForTests(name: string | null | undefined): void {
  companyForTests = name
}

/** Tests stand in a made-up maker website; undefined goes back to the build's. */
export function setForkBrandCompanyUrlForTests(url: string | null | undefined): void {
  companyUrlForTests = url
}

/**
 * Who makes Blackfish ("Blackfish by <name>"): the build's BLACKFISH_COMPANY_NAME, a repository
 * secret like the cloud domain so the public repo never names it. Null when unset: no maker line.
 */
export function forkBrandCompany(): string | null {
  if (companyForTests !== undefined) {
    return companyForTests
  }
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  const defined = typeof BLACKFISH_COMPANY_NAME !== 'undefined'
  return (defined && BLACKFISH_COMPANY_NAME?.trim()) || null
}

/** An http(s) URL as written, else null: a define that is not one never becomes a link. */
export function forkHttpUrlOrNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) {
    return null
  }
  try {
    const url = new URL(trimmed)
    return url.protocol === 'https:' || url.protocol === 'http:' ? trimmed : null
  } catch {
    return null
  }
}

/**
 * The maker's website (BAD-1953): the build's BLACKFISH_COMPANY_URL, a repository secret like the
 * name. Null when unset or not an http(s) URL: no maker link.
 */
export function forkBrandCompanyUrl(): string | null {
  if (companyUrlForTests !== undefined) {
    return forkHttpUrlOrNull(companyUrlForTests)
  }
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  const defined = typeof BLACKFISH_COMPANY_URL !== 'undefined'
  return forkHttpUrlOrNull(defined ? BLACKFISH_COMPANY_URL : null)
}

/** The project Blackfish is built on, acknowledged in About, Settings and the notices. */
export const FORK_UPSTREAM_CREDIT = {
  name: 'Orca',
  author: 'Stably AI',
  url: 'https://github.com/stablyai/orca',
  license: 'MIT License',
  licenseUrl: 'https://github.com/stablyai/orca/blob/main/LICENSE'
} as const

// "Orca", not the "Orca Fork" data folder name. A "stock "/"upstream " prefix is matched and kept
// as written instead of a lookbehind, which the phone page's pre-route scripts cannot use (iOS 15.1).
const PRODUCT_NAME = /([Ss]tock |[Uu]pstream )?\bOrca\b(?! Fork\b)/g
const UPSTREAM_SERVICE_AFTER = /^ (?:Cloud|[Aa]ccount|Relay|Mobile)\b/

let enabled = true

/**
 * Off only in the unit-test setup (vitest-fork-brand-off.ts), so upstream's tests keep asserting
 * upstream's copy; the brand tests turn it back on.
 */
export function setForkBrandEnabled(value: boolean): void {
  enabled = value
}

let readCloudProvider: () => ForkCloudProvider | undefined = () => undefined

/** Each process says where the cloud provider setting is read; unset reads as not upstream's. */
export function setForkBrandCloudProviderReader(reader: () => ForkCloudProvider | undefined): void {
  readCloudProvider = reader
}

function keepsUpstreamServiceNames(): boolean {
  try {
    return readCloudProvider() === 'orca'
  } catch {
    return false
  }
}

/** The text with the product name as Blackfish; never throws (BAD-1993): any failure gives it back. */
export function forkBrandText(text: string): string {
  if (!enabled || typeof text !== 'string' || !text.includes('Orca')) {
    return text
  }
  try {
    const keepServices = keepsUpstreamServiceNames()
    return text.replace(PRODUCT_NAME, (match, upstreamPrefix: string | undefined, offset: number) =>
      upstreamPrefix ||
      isPathSegment(text, offset, match.length) ||
      (keepServices &&
        // The few words after the match are all the test reads: no copy of a long text's rest.
        UPSTREAM_SERVICE_AFTER.test(text.slice(offset + match.length, offset + match.length + 16)))
        ? match
        : FORK_BRAND_NAME
    )
  } catch {
    return text
  }
}

// A folder named Orca in a path ("~/Orca/notes", "C:\\Orca") is a name on disk, not the product.
function isPathSegment(text: string, offset: number, length: number): boolean {
  return /[/\\]/.test(text.charAt(offset - 1)) || /[/\\]/.test(text.charAt(offset + length))
}

/**
 * The text branded everywhere except inside the given verbatim values (a host, folder or person
 * named "Orca..." that was interpolated into it), which stay as they are. Never throws (BAD-1993).
 */
export function forkBrandTextKeeping(text: string, verbatim: readonly string[]): string {
  if (typeof text !== 'string') {
    return text
  }
  try {
    // Only a value naming Orca needs keeping; splitting on any other could cut a name in two.
    const kept = (Array.isArray(verbatim) ? verbatim : []).filter(
      (value): value is string =>
        typeof value === 'string' && value.includes('Orca') && text.includes(value)
    )
    if (kept.length === 0) {
      return forkBrandText(text)
    }
    return brandAroundKept(text, kept)
  } catch {
    return text
  }
}

// A literal search, not a RegExp of the values (BAD-1994): a value can be any size (a pasted report)
// and a RegExp over it was too large for V8 and threw inside a render. A copy sorted in place, not
// toSorted, which the phone's engine lacks (BAD-1993). At each step the earliest kept value wins, the
// longest at a tie, as the old alternation did.
function brandAroundKept(text: string, kept: readonly string[]): string {
  const values = [...kept].sort((a, b) => b.length - a.length)
  const parts: string[] = []
  let from = 0
  while (from < text.length) {
    let at = -1
    let value = ''
    for (const candidate of values) {
      const index = text.indexOf(candidate, from)
      if (index !== -1 && (at === -1 || index < at)) {
        at = index
        value = candidate
      }
    }
    if (at === -1) {
      break
    }
    parts.push(forkBrandText(text.slice(from, at)), value)
    from = at + value.length
  }
  parts.push(forkBrandText(text.slice(from)))
  return parts.join('')
}
