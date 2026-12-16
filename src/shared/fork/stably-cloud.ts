// Hosted cloud services switch (BAD-896, BAD-1887; FORK.md "One switch for upstream's cloud
// services" and "Blackfish Cloud provider"): every hosted service (sign-in, phone relay, push
// gateway, connector, share links, what's-new feeds, plugin stats and kill list) answers to one
// provider: upstream Orca's hosts, Blackfish Cloud's hosts (<service>.<domain>, the domain a build
// define or a setting, never a literal in this repo), or none.
// Self-contained so the renderer and the main process share it.
import { unknownField } from './unknown-field'

export type ForkCloudProvider = 'orca' | 'blackfish' | 'none'
export const FORK_CLOUD_PROVIDERS: readonly ForkCloudProvider[] = ['orca', 'blackfish', 'none']

export type ForkCloudService = 'login' | 'connector' | 'share' | 'push' | 'relay' | 'feeds'
export const FORK_CLOUD_SERVICES: readonly ForkCloudService[] = [
  'login',
  'connector',
  'share',
  'push',
  'relay',
  'feeds'
]

export type ForkStablyCloudSettings = {
  /** Fork (BAD-896): true calls upstream's hosted services, false calls none; unset follows the build default (off unless the build says on). Read only when forkCloudProvider is unset. */
  forkStablyCloudEnabled?: boolean
  /** Fork (BAD-1887): who hosts the cloud services: "orca" (upstream), "blackfish" (Blackfish Cloud) or "none"; unset follows forkStablyCloudEnabled, then the build default. */
  forkCloudProvider?: ForkCloudProvider
  /** Fork (BAD-1887): Blackfish Cloud sign-in origin for a self-hosted copy; unset is https://login.<domain>. Read only with the provider blackfish. */
  forkCloudLoginUrl?: string
  /** Fork (BAD-1887): Blackfish Cloud connector origin for a self-hosted copy; unset is https://connector.<domain>. Read only with the provider blackfish. */
  forkCloudConnectorUrl?: string
  /** Fork (BAD-1887): Blackfish Cloud share-link origin for a self-hosted copy; unset is https://share.<domain>. Read only with the provider blackfish. */
  forkCloudShareUrl?: string
  /** Fork (BAD-1887): Blackfish Cloud phone push origin for a self-hosted copy; unset is https://push.<domain>. Read only with the provider blackfish. */
  forkCloudPushUrl?: string
  /** Fork (BAD-1887): Blackfish Cloud phone relay origin for a self-hosted copy; unset is https://relay.<domain>. Read only with the provider blackfish. */
  forkCloudRelayUrl?: string
  /** Fork (BAD-1887): Blackfish Cloud feeds origin (what's new, plugin stats and safety list) for a self-hosted copy; unset is https://feeds.<domain>. Read only with the provider blackfish. */
  forkCloudFeedsUrl?: string
  /** Fork (BAD-1887): Blackfish Cloud's domain (services at <service>.<domain>); unset is the build's BLACKFISH_CLOUD_DOMAIN. Read only with the provider blackfish. */
  forkCloudDomain?: string
}

export const FORK_STABLY_CLOUD_OFF_MESSAGE =
  'Hosted cloud services are off in this build (forkCloudProvider is none).'

/** Upstream Orca's hosts, exactly the addresses the stock app calls. */
export const ORCA_CLOUD_SERVICE_URLS: Readonly<Record<ForkCloudService, string>> = {
  login: 'https://login.onorca.dev',
  connector: 'https://connector.orca.dev',
  share: 'https://share.onorca.dev',
  push: 'https://push.onorca.dev',
  relay: 'https://relay.onorca.dev',
  feeds: 'https://orca.dev'
}

export const BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE =
  'Blackfish Cloud is not configured in this build: no domain is built in and forkCloudDomain is unset.'

/** The desktop's public OAuth client id at Blackfish Cloud's sign-in service (upstream's is orca-desktop). */
export const BLACKFISH_DESKTOP_CLIENT_ID = 'blackfish-desktop'

/** The per-service override setting a self-hoster sets (provider blackfish only). */
export const FORK_CLOUD_SERVICE_URL_KEYS: Readonly<
  Record<ForkCloudService, keyof ForkStablyCloudSettings>
> = {
  login: 'forkCloudLoginUrl',
  connector: 'forkCloudConnectorUrl',
  share: 'forkCloudShareUrl',
  push: 'forkCloudPushUrl',
  relay: 'forkCloudRelayUrl',
  feeds: 'forkCloudFeedsUrl'
}

declare const ORCA_FORK_STABLY_CLOUD_DEFAULT: boolean | undefined
declare const ORCA_FORK_CLOUD_PROVIDER_DEFAULT: string | undefined
declare const BLACKFISH_CLOUD_DOMAIN: string | undefined

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** A bare lowercase domain name (example.test), or null for anything else. */
export function cleanForkCloudDomain(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const domain = value.trim().toLowerCase().replace(/\.$/, '')
  return DOMAIN.test(domain) ? domain : null
}

/** The domain the build carries (BLACKFISH_CLOUD_DOMAIN), or null when it has none. */
export function blackfishCloudBuildDomain(): string | null {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  const defined = typeof BLACKFISH_CLOUD_DOMAIN !== 'undefined'
  return defined ? cleanForkCloudDomain(BLACKFISH_CLOUD_DOMAIN) : null
}

/** Blackfish Cloud's domain: the forkCloudDomain setting, else the build's, else null (not configured). */
export function blackfishCloudDomain(
  settings: unknown,
  buildDomain: string | null = blackfishCloudBuildDomain()
): string | null {
  return cleanForkCloudDomain(unknownField(settings, 'forkCloudDomain')) ?? buildDomain
}

/** https://<service>.<domain> */
export function blackfishCloudServiceUrl(service: ForkCloudService, domain: string): string {
  return `https://${service}.${domain}`
}

export function isForkCloudProvider(value: unknown): value is ForkCloudProvider {
  return value === 'orca' || value === 'blackfish' || value === 'none'
}

/** What an unset setting means: the build's compiled-in default, off when the build set none. */
export function forkStablyCloudBuildDefault(): boolean {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  const defined = typeof ORCA_FORK_STABLY_CLOUD_DEFAULT !== 'undefined'
  return defined && ORCA_FORK_STABLY_CLOUD_DEFAULT === true
}

/**
 * The provider an unset setting means: ORCA_FORK_CLOUD_PROVIDER_DEFAULT when the build names one,
 * else ORCA_FORK_STABLY_CLOUD_DEFAULT (on is orca, anything else none).
 */
export function forkCloudProviderBuildDefault(): ForkCloudProvider {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  const named = typeof ORCA_FORK_CLOUD_PROVIDER_DEFAULT !== 'undefined'
  if (named && isForkCloudProvider(ORCA_FORK_CLOUD_PROVIDER_DEFAULT)) {
    return ORCA_FORK_CLOUD_PROVIDER_DEFAULT
  }
  return forkStablyCloudBuildDefault() ? 'orca' : 'none'
}

/**
 * The chosen provider: a saved forkCloudProvider wins; else a saved forkStablyCloudEnabled
 * (true is orca, false is none, as before BAD-1887); else the build default.
 */
export function forkCloudProvider(
  settings: unknown,
  buildDefault: ForkCloudProvider = forkCloudProviderBuildDefault()
): ForkCloudProvider {
  const provider = unknownField(settings, 'forkCloudProvider')
  if (isForkCloudProvider(provider)) {
    return provider
  }
  const enabled = unknownField(settings, 'forkStablyCloudEnabled')
  if (typeof enabled === 'boolean') {
    return enabled ? 'orca' : 'none'
  }
  return buildDefault
}

/** True when some provider's hosted services may be called (the provider is not none). */
export function forkStablyCloudEnabled(
  settings: unknown,
  buildDefault: boolean | ForkCloudProvider = forkCloudProviderBuildDefault()
): boolean {
  const fallback =
    typeof buildDefault === 'boolean' ? (buildDefault ? 'orca' : 'none') : buildDefault
  return forkCloudProvider(settings, fallback) !== 'none'
}

function cleanOverrideOrigin(value: unknown, allowLoopbackHttp: boolean): string | null {
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  try {
    const url = new URL(value.trim())
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    const secure =
      url.protocol === 'https:' || (url.protocol === 'http:' && loopback && allowLoopbackHttp)
    const bare = !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
    return secure && bare ? url.origin : null
  } catch {
    return null
  }
}

/**
 * The base URL of one service for the chosen provider, or null with the provider none or with
 * blackfish and no domain. With blackfish, a valid override setting (an https origin; loopback http
 * only when allowed) wins over https://<service>.<domain>.
 */
export function forkCloudServiceUrlFor(
  settings: unknown,
  service: ForkCloudService,
  options: {
    allowLoopbackHttp?: boolean
    buildDefault?: ForkCloudProvider
    buildDomain?: string | null
  } = {}
): string | null {
  const provider = forkCloudProvider(settings, options.buildDefault)
  if (provider === 'none') {
    return null
  }
  if (provider === 'orca') {
    return ORCA_CLOUD_SERVICE_URLS[service]
  }
  const domain = blackfishCloudDomain(settings, options.buildDomain)
  if (!domain) {
    return null
  }
  const override = cleanOverrideOrigin(
    unknownField(settings, FORK_CLOUD_SERVICE_URL_KEYS[service]),
    options.allowLoopbackHttp ?? false
  )
  return override ?? blackfishCloudServiceUrl(service, domain)
}

/** Whether the provider's services can be called: orca, or blackfish with a domain. */
export function forkCloudConfigured(
  settings: unknown,
  options: { buildDefault?: ForkCloudProvider; buildDomain?: string | null } = {}
): boolean {
  const provider = forkCloudProvider(settings, options.buildDefault)
  return (
    provider === 'orca' ||
    (provider === 'blackfish' && blackfishCloudDomain(settings, options.buildDomain) !== null)
  )
}

/** Why no service can be called: the off message, or Blackfish's not-configured one. */
export function forkCloudOffMessage(settings: unknown): string {
  return forkCloudProvider(settings) === 'blackfish'
    ? BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE
    : FORK_STABLY_CLOUD_OFF_MESSAGE
}

/** Whether `hostname` is one of the provider's first-party hosts (its domain or a subdomain). */
export function isForkCloudFirstPartyHost(
  provider: ForkCloudProvider,
  hostname: string,
  blackfishDomain: string | null
): boolean {
  const domains =
    provider === 'orca'
      ? ['onorca.dev', 'orca.dev']
      : provider === 'blackfish' && blackfishDomain
        ? [blackfishDomain]
        : []
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
}
