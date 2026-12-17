// The production Wrangler config for the connector, written from the domain at deploy time so the
// repository never names it (docs/blackfish-cloud.md "Domain"). Pure, so the test checks it.
const DOMAIN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const D1_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const SERVICE = 'connector'
export const WORKER_NAME = 'blackfish-connector'
export const D1_NAME = 'blackfish-connector'

// Each Worker secret and the name it is kept under in a secrets store. The deploy reads either name
// from the environment, the store name first.
export const SECRETS = [
  ['ADMIN_TOKEN', 'BLACKFISH_CONNECTOR_ADMIN_TOKEN'],
  ['TOKEN_KEY', 'BLACKFISH_CONNECTOR_TOKEN_KEY'],
  ['GITHUB_WEBHOOK_SECRET', 'BLACKFISH_GITHUB_WEBHOOK_SECRET'],
  ['GITHUB_APP_ID', 'BLACKFISH_GITHUB_APP_ID'],
  ['GITHUB_APP_SLUG', 'BLACKFISH_GITHUB_APP_SLUG'],
  ['GITHUB_APP_BOT_USER_ID', 'BLACKFISH_GITHUB_APP_BOT_USER_ID'],
  ['GITHUB_APP_PRIVATE_KEY', 'BLACKFISH_GITHUB_APP_PRIVATE_KEY'],
  ['GITHUB_APP_CLIENT_ID', 'BLACKFISH_GITHUB_APP_CLIENT_ID'],
  ['GITHUB_APP_CLIENT_SECRET', 'BLACKFISH_GITHUB_APP_CLIENT_SECRET'],
  ['LINEAR_CLIENT_ID', 'BLACKFISH_LINEAR_CLIENT_ID'],
  ['LINEAR_CLIENT_SECRET', 'BLACKFISH_LINEAR_CLIENT_SECRET'],
  ['LINEAR_WEBHOOK_SECRET', 'BLACKFISH_CONNECTOR_LINEAR_WEBHOOK_SECRET'],
  ['LINEAR_APP_WEBHOOK_SECRET', 'BLACKFISH_LINEAR_APP_WEBHOOK_SECRET'],
  ['SLACK_CLIENT_ID', 'BLACKFISH_SLACK_CLIENT_ID'],
  ['SLACK_CLIENT_SECRET', 'BLACKFISH_SLACK_CLIENT_SECRET'],
  ['SLACK_SIGNING_SECRET', 'BLACKFISH_CONNECTOR_SLACK_SIGNING_SECRET']
]

/** The Worker's secrets found in `env`, by the Worker's names. */
export function workerSecrets(env) {
  return Object.fromEntries(
    SECRETS.flatMap(([name, stored]) => {
      const value = env[stored] || env[name]
      return value ? [[name, value]] : []
    })
  )
}

/**
 * `base` is wrangler.jsonc as read; `fromDir` is how the generated file reaches the package folder
 * (its main and alias paths are rewritten to stay correct from where it is written).
 */
export function productionConfig(base, { domain, d1Id, fromDir }) {
  if (!DOMAIN.test(domain ?? '')) {
    throw new Error('BLACKFISH_CLOUD_DOMAIN is missing or not a domain name')
  }
  if (!D1_ID.test(d1Id ?? '')) {
    throw new Error('the D1 database id is missing or malformed')
  }
  const rebase = (path) => `${fromDir}/${path}`
  const config = {
    ...base,
    name: WORKER_NAME,
    main: rebase(base.main),
    alias: Object.fromEntries(Object.entries(base.alias ?? {}).map(([name, path]) => [name, rebase(path)])),
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: `${SERVICE}.${domain}`, custom_domain: true }],
    d1_databases: [{ binding: 'DB', database_name: D1_NAME, database_id: d1Id }],
    vars: {
      ...base.vars,
      LOGIN_ISSUER: `https://login.${domain}`,
      LOGIN_JWKS_URL: `https://login.${domain}/.well-known/jwks.json`
    }
  }
  delete config.$schema
  checkProductionConfig(config, domain)
  return config
}

/** Refuses a config that would publish anywhere but <service>.<domain>. */
export function checkProductionConfig(config, domain) {
  const [first, ...rest] = config.routes ?? []
  if (first?.pattern !== `${SERVICE}.${domain}` || first.custom_domain !== true) {
    throw new Error(`the first route must be ${SERVICE}.<domain> as a custom domain`)
  }
  for (const route of rest) {
    const pattern = typeof route === 'string' ? route : route.pattern
    if (!pattern.endsWith(`.${domain}`) && !pattern.includes(`.${domain}/`)) {
      throw new Error('every route must be on the Blackfish domain')
    }
  }
  if (config.workers_dev !== false || config.preview_urls !== false) {
    throw new Error('workers.dev and preview URLs must stay off')
  }
}
