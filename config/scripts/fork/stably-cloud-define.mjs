// Fork (BAD-1381): the build default for upstream's cloud services (BAD-896) as a compile-time
// define. electron-vite reads ORCA_FORK_STABLY_CLOUD_DEFAULT for the app; the headless server
// bundle is built by esbuild and has to carry the same value, or a server built under `on` reads
// the default as off and cannot sign in to Orca Cloud.
// Fork (BAD-1887): ORCA_FORK_CLOUD_PROVIDER_DEFAULT (orca, blackfish or none) is carried the same
// way, and so is BLACKFISH_CLOUD_DOMAIN (Blackfish Cloud's domain, from a repository secret in
// fork-sync); config/build-plugins/fork-build-defines.ts reads both for the app.
// Fork (BAD-1950): BLACKFISH_COMPANY_NAME (who makes Blackfish, a repository secret) likewise, and
// (BAD-1953) BLACKFISH_COMPANY_URL, the maker's website.
const CLOUD_PROVIDERS = ['orca', 'blackfish', 'none']

export function blackfishCompanyNameDefineLiteral(env = process.env) {
  return JSON.stringify(env.BLACKFISH_COMPANY_NAME?.trim() ?? '')
}

export function blackfishCompanyUrlDefineLiteral(env = process.env) {
  return JSON.stringify(env.BLACKFISH_COMPANY_URL?.trim() ?? '')
}

export function forkStablyCloudDefineLiteral(env = process.env) {
  return env.ORCA_FORK_STABLY_CLOUD_DEFAULT === 'on' ? 'true' : 'false'
}

export function forkCloudProviderDefineLiteral(env = process.env) {
  const named = env.ORCA_FORK_CLOUD_PROVIDER_DEFAULT?.trim() ?? ''
  if (CLOUD_PROVIDERS.includes(named)) {
    return JSON.stringify(named)
  }
  // BAD-1956: a build carrying Blackfish Cloud's domain defaults to it.
  return JSON.stringify(env.BLACKFISH_CLOUD_DOMAIN?.trim() ? 'blackfish' : '')
}

export function blackfishCloudDomainDefineLiteral(env = process.env) {
  return JSON.stringify(env.BLACKFISH_CLOUD_DOMAIN?.trim().toLowerCase() ?? '')
}

export function forkStablyCloudDefine(env = process.env) {
  return {
    ORCA_FORK_STABLY_CLOUD_DEFAULT: forkStablyCloudDefineLiteral(env),
    ORCA_FORK_CLOUD_PROVIDER_DEFAULT: forkCloudProviderDefineLiteral(env),
    BLACKFISH_CLOUD_DOMAIN: blackfishCloudDomainDefineLiteral(env),
    BLACKFISH_COMPANY_NAME: blackfishCompanyNameDefineLiteral(env),
    BLACKFISH_COMPANY_URL: blackfishCompanyUrlDefineLiteral(env)
  }
}
