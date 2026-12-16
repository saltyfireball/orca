// Upstream cloud services switch (BAD-896, FORK.md "One switch for upstream's cloud services"):
// every hosted service that belongs to the upstream project (sign-in, phone relay, push gateway,
// connector, share links, what's-new feeds, plugin stats and kill list) answers to this one value.
// Self-contained so the renderer and the main process share it.
import { unknownField } from './unknown-field'

export type ForkStablyCloudSettings = {
  /** Fork (BAD-896): true calls upstream's hosted services, false calls none; unset follows the build default (off unless the build says on). */
  forkStablyCloudEnabled?: boolean
  /** Fork (BAD-1887): who hosts the cloud services: upstream Orca, Blackfish or none; unset follows forkStablyCloudEnabled (true is orca, false is none). */
  forkCloudProvider?: ForkCloudProvider
  /** Fork (BAD-1887): the domain of the Blackfish services (each is https://<service>.<domain>); unset uses the domain built in, if any. */
  forkCloudDomain?: string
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

// Blackfish Cloud (docs/blackfish-cloud.md). BAD-1889 stand-in for the provider reader the
// foundation card (BAD-1887) owns: same names, replaced when that lands.
export const FORK_CLOUD_PROVIDERS = ['orca', 'blackfish', 'none'] as const
export type ForkCloudProvider = (typeof FORK_CLOUD_PROVIDERS)[number]

/** The provider of every hosted service: a saved choice, else what forkStablyCloudEnabled says. */
export function forkCloudProvider(
  settings: unknown,
  buildDefault: boolean = forkStablyCloudBuildDefault()
): ForkCloudProvider {
  const chosen = unknownField(settings, 'forkCloudProvider')
  if (FORK_CLOUD_PROVIDERS.some((provider) => provider === chosen)) {
    return chosen as ForkCloudProvider
  }
  return forkStablyCloudEnabled(settings, buildDefault) ? 'orca' : 'none'
}

export type ForkCloudService = 'login' | 'connector' | 'share' | 'push' | 'relay' | 'feeds'

declare const BLACKFISH_CLOUD_DOMAIN: string | undefined

const DOMAIN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

function cleanDomain(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return DOMAIN.test(text) ? text : null
}

/** The Blackfish services' domain: the saved one, else the one built in, else null (not configured). */
export function forkCloudDomain(settings: unknown): string | null {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside builds that define it; a bare read throws.
  const built = typeof BLACKFISH_CLOUD_DOMAIN === 'undefined' ? undefined : BLACKFISH_CLOUD_DOMAIN
  return cleanDomain(unknownField(settings, 'forkCloudDomain')) ?? cleanDomain(built)
}

/** https://<service>.<domain> for the Blackfish provider, or null when no domain is configured. */
export function blackfishCloudServiceUrl(
  settings: unknown,
  service: ForkCloudService
): string | null {
  const domain = forkCloudDomain(settings)
  return domain ? `https://${service}.${domain}` : null
}
