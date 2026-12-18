// Fork build defines, folded into electron.vite.config.ts's DARK_BUILD_DEFINES so that upstream
// file stays within its line budget.
// Fork (BAD-896): ORCA_FORK_STABLY_CLOUD_DEFAULT=on builds with upstream's cloud services on until
// the setting says otherwise; anything else is off.
// Fork (BAD-1887): ORCA_FORK_CLOUD_PROVIDER_DEFAULT=orca|blackfish|none names the provider a new
// install starts with and wins over the switch above. Unset (BAD-1956): blackfish when the build
// carries BLACKFISH_CLOUD_DOMAIN, else the switch above decides.
// BLACKFISH_CLOUD_DOMAIN is Blackfish Cloud's domain (services at <service>.<domain>); fork-sync
// reads it from a repository secret, so the repo never names it. Unset: Blackfish is not configured
// until the forkCloudDomain setting names one.
// Fork (BAD-1950): BLACKFISH_COMPANY_NAME is who makes Blackfish, shown as "Blackfish by <name>" in
// About and Settings; a repository secret like the domain. Unset: no maker line.
// Fork (BAD-1953): BLACKFISH_COMPANY_URL is the maker's website (About, Help, Settings), a
// repository secret the same way. Unset or not an http(s) URL: no maker link.
const CLOUD_PROVIDERS = ['orca', 'blackfish', 'none']

export function blackfishCloudDomainDefineLiteral(env: NodeJS.ProcessEnv = process.env): string {
  return JSON.stringify(env.BLACKFISH_CLOUD_DOMAIN?.trim().toLowerCase() ?? '')
}

export function blackfishCompanyNameDefineLiteral(env: NodeJS.ProcessEnv = process.env): string {
  return JSON.stringify(env.BLACKFISH_COMPANY_NAME?.trim() ?? '')
}

export function blackfishCompanyUrlDefineLiteral(env: NodeJS.ProcessEnv = process.env): string {
  return JSON.stringify(env.BLACKFISH_COMPANY_URL?.trim() ?? '')
}

export function forkCloudProviderDefineLiteral(env: NodeJS.ProcessEnv = process.env): string {
  const named = env.ORCA_FORK_CLOUD_PROVIDER_DEFAULT?.trim() ?? ''
  if (CLOUD_PROVIDERS.includes(named)) {
    return JSON.stringify(named)
  }
  return JSON.stringify(env.BLACKFISH_CLOUD_DOMAIN?.trim() ? 'blackfish' : '')
}

export function withForkBuildDefines<T extends Record<string, string>>(
  defines: T,
  env: NodeJS.ProcessEnv = process.env
): T & {
  ORCA_FORK_STABLY_CLOUD_DEFAULT: string
  ORCA_FORK_CLOUD_PROVIDER_DEFAULT: string
  BLACKFISH_CLOUD_DOMAIN: string
  BLACKFISH_COMPANY_NAME: string
  BLACKFISH_COMPANY_URL: string
} {
  const cloudDefault = env.ORCA_FORK_STABLY_CLOUD_DEFAULT === 'on' ? 'true' : 'false'
  return {
    ...defines,
    ORCA_FORK_STABLY_CLOUD_DEFAULT: cloudDefault,
    ORCA_FORK_CLOUD_PROVIDER_DEFAULT: forkCloudProviderDefineLiteral(env),
    BLACKFISH_CLOUD_DOMAIN: blackfishCloudDomainDefineLiteral(env),
    BLACKFISH_COMPANY_NAME: blackfishCompanyNameDefineLiteral(env),
    BLACKFISH_COMPANY_URL: blackfishCompanyUrlDefineLiteral(env)
  }
}
