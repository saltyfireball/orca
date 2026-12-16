// Upstream cloud services switch (BAD-896, FORK.md "One switch for upstream's cloud services"):
// every hosted service that belongs to the upstream project (sign-in, phone relay, push gateway,
// connector, share links, what's-new feeds, plugin stats and kill list) answers to this one value.
// Self-contained so the renderer and the main process share it.
import { unknownField } from './unknown-field'

export type ForkStablyCloudSettings = {
  /** Fork (BAD-896): true calls upstream's hosted services, false calls none; unset follows the build default (off unless the build says on). */
  forkStablyCloudEnabled?: boolean
}

export const FORK_STABLY_CLOUD_OFF_MESSAGE =
  'Upstream cloud services are off in this build (forkStablyCloudEnabled).'

declare const ORCA_FORK_STABLY_CLOUD_DEFAULT: boolean | undefined

/** What an unset setting means: the build's compiled-in default, off when the build set none. */
export function forkStablyCloudBuildDefault(): boolean {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  const defined = typeof ORCA_FORK_STABLY_CLOUD_DEFAULT !== 'undefined'
  return defined && ORCA_FORK_STABLY_CLOUD_DEFAULT === true
}

export function forkStablyCloudEnabled(
  settings: unknown,
  buildDefault: boolean = forkStablyCloudBuildDefault()
): boolean {
  const value = unknownField(settings, 'forkStablyCloudEnabled')
  return typeof value === 'boolean' ? value : buildDefault
}

// Blackfish Cloud (BAD-1886): which hosted services the app calls. Stand-in until the foundation
// card (BAD-1887) lands its reader under these same names: an explicit `forkCloudProvider` wins,
// otherwise the upstream switch above picks upstream's services or none, exactly as before.
// Blackfish's services live at https://<service>.<domain>; the domain is configuration (the
// build's BLACKFISH_CLOUD_DOMAIN, or the forkCloudDomain setting), never a literal in the source.
export type ForkCloudProvider = 'orca' | 'blackfish' | 'none'

export type ForkCloudService = 'share' | 'feeds'

export const FORK_UPSTREAM_CLOUD_SERVICE_URLS: Record<ForkCloudService, string> = {
  share: 'https://share.onorca.dev',
  feeds: 'https://orca.dev'
}

export const FORK_CLOUD_DOMAIN_MISSING_MESSAGE =
  'Blackfish cloud services have no domain in this build (forkCloudDomain).'

declare const BLACKFISH_CLOUD_DOMAIN: string | undefined

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

function cloudDomain(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const domain = value.trim().toLowerCase().replace(/\.$/, '')
  return DOMAIN_PATTERN.test(domain) ? domain : null
}

/** The Blackfish domain compiled into this build; null when the build set none. */
export function blackfishCloudBuildDomain(): string | null {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside builds that define it.
  return typeof BLACKFISH_CLOUD_DOMAIN === 'undefined' ? null : cloudDomain(BLACKFISH_CLOUD_DOMAIN)
}

/** The saved forkCloudDomain wins over the build's domain. */
export function forkCloudDomain(
  settings: unknown,
  buildDomain: string | null = blackfishCloudBuildDomain()
): string | null {
  return cloudDomain(unknownField(settings, 'forkCloudDomain')) ?? buildDomain
}

export function forkCloudProvider(
  settings: unknown,
  buildDefault: boolean = forkStablyCloudBuildDefault()
): ForkCloudProvider {
  const value = unknownField(settings, 'forkCloudProvider')
  if (value === 'orca' || value === 'blackfish' || value === 'none') {
    return value
  }
  return forkStablyCloudEnabled(settings, buildDefault) ? 'orca' : 'none'
}

/** A service's base URL for a provider; null for none, or for Blackfish with no domain. */
export function forkCloudServiceUrlFor(
  provider: ForkCloudProvider,
  service: ForkCloudService,
  domain: string | null
): string | null {
  if (provider === 'orca') {
    return FORK_UPSTREAM_CLOUD_SERVICE_URLS[service]
  }
  return provider === 'blackfish' && domain ? `https://${service}.${domain}` : null
}
