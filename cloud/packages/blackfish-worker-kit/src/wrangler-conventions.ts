// Wrangler config conventions every Blackfish Worker follows (docs/blackfish-cloud.md, "Deploy").
// The checked-in wrangler.jsonc names no host: routes are generated at deploy time from
// BLACKFISH_CLOUD_DOMAIN (deploy.ts), and the generated config is checked again before wrangler runs.
//
// - checkBlackfishWranglerConfig (each app's own test, on its wrangler.jsonc): the top level is the
//   local Worker (name blackfish-<service>-local, workers_dev off), `env.production` is the deployed
//   one (name blackfish-<service>, workers_dev off), and neither carries a route.
// - checkBlackfishDeployConfig (deploy.ts, on the generated config): the production routes are
//   custom domains only, the first on <service>.<domain>, any further ones on another host of the
//   same domain (the relay's cell is relay-cell.<domain>; region probes may sit under
//   *.relay.<domain>). A workers.dev route or another zone is refused.
// - Secrets are never vars: a var named like a key, token, secret or password is refused. Secrets go
//   in with `wrangler secret put NAME` from stdin.
import { blackfishDomain, blackfishHostname, blackfishWorkerName, type BlackfishService } from './hosts'

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PRIVATE|_KEY$|^KEY$|_P8$)/i
// Public values that look like secrets by name but are not.
const PUBLIC_VARS = new Set(['JWKS_URL', 'PUBLIC_KEY_ID'])

type Json = Record<string, unknown>

function record(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null
}

/** Parses wrangler's JSONC: line and block comments and trailing commas, outside strings. */
export function parseJsonc(text: string): unknown {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!
    if (inString) {
      out += char
      if (char === '\\') {
        out += text[i + 1] ?? ''
        i += 1
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      inString = true
      out += char
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        i += 1
      }
      out += '\n'
    } else if (char === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2)
      if (i < 0) {
        throw new Error('unterminated block comment')
      }
      i += 1
    } else {
      out += char
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

function varProblems(where: string, config: Json): string[] {
  const vars = record(config.vars) ?? {}
  return Object.keys(vars)
    .filter((name) => SECRET_NAME.test(name) && !PUBLIC_VARS.has(name))
    .map((name) => `${where}: var ${name} looks like a secret; use wrangler secret put`)
}

function hasRoutes(config: Json): boolean {
  return config.routes !== undefined || config.route !== undefined
}

/** Every way a checked-in wrangler.jsonc breaks the conventions for `service`; empty when none. */
export function checkBlackfishWranglerConfig(config: unknown, service: BlackfishService): string[] {
  const top = record(config)
  if (!top) {
    return ['config is not an object']
  }
  const problems: string[] = []
  const name = blackfishWorkerName(service)
  if (top.name !== `${name}-local`) {
    problems.push(`name must be ${name}-local (the local Worker)`)
  }
  if (typeof top.main !== 'string' || !top.main) {
    problems.push('main must name the Worker entry')
  }
  if (typeof top.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(top.compatibility_date)) {
    problems.push('compatibility_date must be a YYYY-MM-DD date')
  }
  if (top.workers_dev !== false) {
    problems.push('workers_dev must be false')
  }
  if (hasRoutes(top)) {
    problems.push('the local Worker must have no routes')
  }
  problems.push(...varProblems('local', top))
  const production = record(record(top.env)?.production)
  if (!production) {
    problems.push('env.production is missing')
    return problems
  }
  if (production.name !== name) {
    problems.push(`env.production.name must be ${name}`)
  }
  if (production.workers_dev !== false) {
    problems.push('env.production.workers_dev must be false')
  }
  if (hasRoutes(production)) {
    problems.push('env.production must carry no routes; the deploy script adds them from BLACKFISH_CLOUD_DOMAIN')
  }
  problems.push(...varProblems('production', production))
  return problems
}

/** Every way a generated deploy config breaks the route rules for `service` on `domain`. */
export function checkBlackfishDeployConfig(config: unknown, service: BlackfishService, domain: string): string[] {
  const top = record(config)
  const production = record(record(top?.env)?.production)
  if (!top || !production) {
    return ['env.production is missing']
  }
  const zone = blackfishDomain(domain)
  const problems: string[] = []
  if (top.workers_dev !== false || production.workers_dev !== false) {
    problems.push('workers_dev must be false')
  }
  if (hasRoutes(top)) {
    problems.push('the local Worker must have no routes')
  }
  problems.push(...varProblems('production', production))
  const routes = Array.isArray(production.routes) ? production.routes.map(record) : []
  const hostname = blackfishHostname(service, zone)
  if (routes[0]?.pattern !== hostname || routes[0]?.custom_domain !== true) {
    problems.push(`env.production.routes must start with a custom domain on ${hostname}`)
  }
  for (const route of routes.slice(1)) {
    const pattern = typeof route?.pattern === 'string' ? route.pattern : ''
    const onZone = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(pattern) && pattern.endsWith(`.${zone}`)
    if (!onZone || route?.custom_domain !== true) {
      problems.push(`env.production route ${pattern || '(none)'} must be a custom domain on the Blackfish domain`)
    }
  }
  return problems
}
