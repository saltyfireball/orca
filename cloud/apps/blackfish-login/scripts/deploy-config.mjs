// The deployed Worker's config, built from the environment at deploy time so the service domain,
// the allow-list and the database id are never written in this public repo (docs/blackfish-cloud.md).
import { RATE_LIMITS } from './rate-limits.mjs'

export const SERVICE = 'login'
export const WORKER_NAME = 'blackfish-login'
export const DATABASE_NAME = 'blackfish-login'

const DOMAIN = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/

function required(env, name) {
  const value = env[name]?.trim()
  if (!value) {
    throw new Error(`${name} is not set`)
  }
  return value
}

/**
 * Reads BLACKFISH_CLOUD_DOMAIN (the base domain), BLACKFISH_LOGIN_ALLOWED_USERS (who may sign in,
 * as the Worker's ALLOWED_GITHUB_USERS reads it), BLACKFISH_LOGIN_GITHUB_CLIENT_ID (the GitHub
 * OAuth App's public id) and the D1 database id.
 */
export function deployConfig(env, databaseId, appDir = '.') {
  const domain = required(env, 'BLACKFISH_CLOUD_DOMAIN').toLowerCase()
  if (!DOMAIN.test(domain)) {
    throw new Error('BLACKFISH_CLOUD_DOMAIN is not a domain name')
  }
  const allowed = required(env, 'BLACKFISH_LOGIN_ALLOWED_USERS')
  const host = `${SERVICE}.${domain}`
  return {
    name: WORKER_NAME,
    main: `${appDir}/src/index.ts`,
    compatibility_date: '2026-11-01',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: true, head_sampling_rate: 1 },
    routes: [{ pattern: host, custom_domain: true }],
    d1_databases: [
      { binding: 'DB', database_name: DATABASE_NAME, database_id: databaseId, migrations_dir: `${appDir}/migrations` }
    ],
    ratelimits: RATE_LIMITS,
    vars: {
      ISSUER: `https://${host}`,
      DESKTOP_CLIENT_IDS: env.BLACKFISH_LOGIN_CLIENT_IDS?.trim() || 'orca-desktop,orca-server',
      ALLOWED_GITHUB_USERS: allowed,
      GITHUB_CLIENT_ID: required(env, 'BLACKFISH_LOGIN_GITHUB_CLIENT_ID'),
      GITHUB_WEB_URL: 'https://github.com',
      GITHUB_API_URL: 'https://api.github.com'
    }
  }
}
