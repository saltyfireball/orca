// The checked-in wrangler.jsonc follows the Blackfish conventions (no host, workers.dev off), and
// the deploy (`pnpm run deploy`, the worker kit's deploy.ts) gives the production Worker its routes
// and the vars it needs from the domain alone.
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { relayLogKind, relayLogLine } from '../src/log'
import { checkBlackfishWranglerConfig, parseJsonc } from '@blackfish-cloud/worker-kit'
import { parseDeployArgs, prepareBlackfishDeploy } from '@blackfish-cloud/worker-kit/deploy'

const DIR = join(import.meta.dirname, '..')
const DOMAIN = 'blackfish.example'

describe('blackfish-relay wrangler config', () => {
  it('follows the Blackfish conventions', () => {
    const config = parseJsonc(readFileSync(join(DIR, 'wrangler.jsonc'), 'utf8'))
    expect(checkBlackfishWranglerConfig(config, 'relay')).toEqual([])
  })

  it('deploys with its routes and every var it needs, from the domain', () => {
    const script = JSON.parse(readFileSync(join(DIR, 'package.json'), 'utf8')).scripts.deploy as string
    const args = script.split(' ').slice(2)
    const plan = prepareBlackfishDeploy({ dir: DIR, domain: DOMAIN, ...parseDeployArgs(args), dryRun: true })
    try {
      const production = JSON.parse(readFileSync(plan.configPath, 'utf8')).env.production
      expect(production.routes).toEqual([
        { pattern: `relay.${DOMAIN}`, custom_domain: true },
        { pattern: `relay-cell.${DOMAIN}`, custom_domain: true }
      ])
      // Worker logs are kept (BAD-1930).
      expect(production.observability).toEqual({ enabled: true, head_sampling_rate: 1 })
      expect(production.vars).toEqual({
        EDGE_BACKEND: 'object',
        EDGE_CELL_ID: 'edge',
        RELAY_JWT_AUDIENCE: 'orca-relay',
        PING_INTERVAL_MS: '30000',
        SILENCE_TIMEOUT_MS: '75000',
        ORPHAN_GRACE_MS: '30000',
        DIRECTOR_HOSTNAME: `relay.${DOMAIN}`,
        DIRECTOR_EDGE_URL: `https://relay-cell.${DOMAIN}`,
        RELAY_AUTH_ISSUER: `https://login.${DOMAIN}`,
        RELAY_JWKS_URL: `https://login.${DOMAIN}/.well-known/jwks.json`,
        ADMIN_ISSUER: `https://relay.${DOMAIN}`
      })
    } finally {
      rmSync(plan.configPath, { force: true })
    }
  })

  it('logs one line per assign and per connection kind, without a token or host id', () => {
    expect(relayLogKind('POST', '/v1/assign')).toBe('assign')
    expect(relayLogKind('GET', '/v1/host/control')).toBe('host')
    expect(relayLogKind('GET', '/v1/connect/abcdefghijklmnop')).toBe('phone')
    expect(relayLogKind('GET', '/v1/host/data/some-conn')).toBe('data')
    expect(relayLogKind('GET', '/health')).toBeNull()
    expect(relayLogKind('POST', '/v1/resolve')).toBeNull()
    expect(JSON.parse(relayLogLine('phone', 101))).toEqual({ event: 'blackfish_relay', kind: 'phone', status: 101, relayed: true })
    expect(JSON.parse(relayLogLine('assign', 200)).relayed).toBe(false)
    expect(JSON.parse(relayLogLine('host', 401))).toMatchObject({ status: 401, relayed: false })
  })
})
