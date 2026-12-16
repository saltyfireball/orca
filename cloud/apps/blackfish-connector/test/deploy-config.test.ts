// BAD-1889: the production config is written from the domain at deploy time; the repository's
// wrangler.jsonc names no domain and publishes nothing.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkProductionConfig, productionConfig } from '../scripts/deploy-config.mjs'
import { PACKAGE_DIR } from './worker-harness'

const base = JSON.parse(readFileSync(join(PACKAGE_DIR, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const D1 = '11111111-2222-4333-8444-555555555555'

describe('production config', () => {
  it('routes connector.<domain> only, with the login service on the same domain', () => {
    const config = productionConfig(base, { domain: 'blackfish.example', d1Id: D1, fromDir: '../..' })
    expect(config.routes).toEqual([{ pattern: 'connector.blackfish.example', custom_domain: true }])
    expect(config.vars.LOGIN_ISSUER).toBe('https://login.blackfish.example')
    expect(config.vars.LOGIN_JWKS_URL).toBe('https://login.blackfish.example/.well-known/jwks.json')
    expect(config.d1_databases).toEqual([{ binding: 'DB', database_name: 'blackfish-connector', database_id: D1 }])
    expect(config.main).toBe('../../src/index.ts')
    expect(config.workers_dev).toBe(false)
  })

  it('refuses no domain, a bad id, a foreign route and workers.dev', () => {
    expect(() => productionConfig(base, { domain: '', d1Id: D1, fromDir: '..' })).toThrow(/BLACKFISH_CLOUD_DOMAIN/)
    expect(() => productionConfig(base, { domain: 'blackfish.example', d1Id: 'local', fromDir: '..' })).toThrow(/D1/)
    const good = productionConfig(base, { domain: 'blackfish.example', d1Id: D1, fromDir: '..' })
    expect(() => checkProductionConfig({ ...good, routes: [...good.routes, { pattern: 'x.other.example' }] }, 'blackfish.example')).toThrow(/domain/)
    expect(() => checkProductionConfig({ ...good, workers_dev: true }, 'blackfish.example')).toThrow(/workers.dev/)
  })

  it('keeps the repository config free of routes and domains', () => {
    expect(base.routes).toBeUndefined()
    expect(base.env).toBeUndefined()
    expect(base.workers_dev).toBe(false)
  })
})
