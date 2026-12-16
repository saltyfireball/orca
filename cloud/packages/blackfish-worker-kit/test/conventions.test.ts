// The wrangler config conventions, the deploy-time routes and the host helpers every Blackfish
// Worker shares. The domain is always configuration; tests use example.test.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BLACKFISH_SERVICES,
  blackfishDomain,
  blackfishHostname,
  blackfishJwksUrl,
  blackfishServiceUrl,
  checkBlackfishDeployConfig,
  checkBlackfishWranglerConfig,
  parseJsonc
} from '../src/index'
import { GENERATED_DEPLOY_CONFIG, parseDeployArgs, prepareBlackfishDeploy } from '../src/deploy'

const DOMAIN = 'blackfish.example.test'

const good = {
  name: 'blackfish-relay-local',
  main: 'src/index.ts',
  compatibility_date: '2026-11-01',
  workers_dev: false,
  vars: { JWKS_URL: 'set at deploy' },
  env: { production: { name: 'blackfish-relay', workers_dev: false } }
}

const deployed = (routes: unknown[]) => ({ ...good, env: { production: { ...good.env.production, routes } } })

describe('checkBlackfishWranglerConfig (the checked-in config)', () => {
  it('passes a config that follows the conventions', () => {
    expect(checkBlackfishWranglerConfig(good, 'relay')).toEqual([])
  })

  it('names each convention a config breaks, a route anywhere included', () => {
    const bad = {
      ...good,
      name: 'relay',
      workers_dev: true,
      routes: ['relay.example.test/*'],
      vars: { GITHUB_CLIENT_SECRET: 'x', SIGNING_KEY: 'y' },
      env: { production: { name: 'blackfish-relay', workers_dev: false, routes: [{ pattern: 'relay.example.test', custom_domain: true }] } }
    }
    expect(checkBlackfishWranglerConfig(bad, 'relay')).toEqual([
      'name must be blackfish-relay-local (the local Worker)',
      'workers_dev must be false',
      'the local Worker must have no routes',
      'local: var GITHUB_CLIENT_SECRET looks like a secret; use wrangler secret put',
      'local: var SIGNING_KEY looks like a secret; use wrangler secret put',
      'env.production must carry no routes; the deploy script adds them from BLACKFISH_CLOUD_DOMAIN'
    ])
    expect(checkBlackfishWranglerConfig({ ...good, env: undefined }, 'relay')).toContain('env.production is missing')
  })

  it('reads wrangler JSONC with comments and trailing commas, leaving strings alone', () => {
    const text = '{\n  // local\n  "name": "a//b", /* x */ "list": [1, 2,],\n}'
    expect(parseJsonc(text)).toEqual({ name: 'a//b', list: [1, 2] })
  })
})

describe('checkBlackfishDeployConfig (the generated config)', () => {
  it('takes the service host first, then further custom domains on the same domain', () => {
    const routes = [
      { pattern: `relay.${DOMAIN}`, custom_domain: true },
      { pattern: `relay-cell.${DOMAIN}`, custom_domain: true },
      { pattern: `eu.relay.${DOMAIN}`, custom_domain: true }
    ]
    expect(checkBlackfishDeployConfig(deployed(routes), 'relay', DOMAIN)).toEqual([])
  })

  it('refuses another zone, a path route, a workers.dev host, and a wrong first route', () => {
    const routes = [
      { pattern: `relay.${DOMAIN}`, custom_domain: true },
      { pattern: 'relay.elsewhere.test', custom_domain: true },
      { pattern: `x.${DOMAIN}/*`, custom_domain: false },
      { pattern: 'blackfish-relay.someone.workers.dev', custom_domain: true }
    ]
    expect(checkBlackfishDeployConfig(deployed(routes), 'relay', DOMAIN)).toEqual([
      'env.production route relay.elsewhere.test must be a custom domain on the Blackfish domain',
      `env.production route x.${DOMAIN}/* must be a custom domain on the Blackfish domain`,
      'env.production route blackfish-relay.someone.workers.dev must be a custom domain on the Blackfish domain'
    ])
    expect(checkBlackfishDeployConfig(deployed(routes.slice(1, 2)), 'relay', DOMAIN)).toContain(
      `env.production.routes must start with a custom domain on relay.${DOMAIN}`
    )
  })
})

describe('the deploy script', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function app(config: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), 'blackfish-deploy-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'wrangler.jsonc'), `// test app\n${JSON.stringify(config)}`)
    return dir
  }

  it('writes the production routes from the domain beside wrangler.jsonc and deploys that file', () => {
    const dir = app(good)
    const plan = prepareBlackfishDeploy({ dir, service: 'relay', domain: DOMAIN, extraHosts: ['relay-cell'], dryRun: true })
    expect(plan.configPath).toBe(join(dir, GENERATED_DEPLOY_CONFIG))
    expect(plan.wranglerArgs).toEqual(['deploy', '--config', plan.configPath, '--env', 'production', '--dry-run'])
    const written = JSON.parse(readFileSync(plan.configPath, 'utf8'))
    expect(written.env.production.routes).toEqual([
      { pattern: `relay.${DOMAIN}`, custom_domain: true },
      { pattern: `relay-cell.${DOMAIN}`, custom_domain: true }
    ])
    expect(written.routes).toBeUndefined()
    expect(written.main).toBe('src/index.ts')
  })

  it('adds the production vars, with the domain filled in, and refuses one named like a secret', () => {
    const dir = app(good)
    const plan = prepareBlackfishDeploy({
      dir,
      service: 'relay',
      domain: DOMAIN,
      vars: { PUBLIC_URL: 'https://push.{domain}', APNS_TOPIC: '{domain-reversed}.app' }
    })
    const written = JSON.parse(readFileSync(plan.configPath, 'utf8'))
    expect(written.env.production.vars).toMatchObject({
      PUBLIC_URL: `https://push.${DOMAIN}`,
      APNS_TOPIC: `${DOMAIN.split('.').reverse().join('.')}.app`
    })
    rmSync(plan.configPath)
    expect(() =>
      prepareBlackfishDeploy({ dir, service: 'relay', domain: DOMAIN, vars: { APNS_KEY: 'x' } })
    ).toThrow(/looks like a secret/)
  })

  it('refuses with no domain, a bad extra host, or a config that breaks the conventions, writing nothing', () => {
    const dir = app(good)
    expect(() => prepareBlackfishDeploy({ dir, service: 'relay', domain: undefined })).toThrow(/BLACKFISH_CLOUD_DOMAIN/)
    expect(() => prepareBlackfishDeploy({ dir, service: 'relay', domain: DOMAIN, extraHosts: ['a/b'] })).toThrow(/host label/)
    const routed = app(deployed([{ pattern: `relay.${DOMAIN}`, custom_domain: true }]))
    expect(() => prepareBlackfishDeploy({ dir: routed, service: 'relay', domain: DOMAIN })).toThrow(/no routes/)
    expect(existsSync(join(dir, GENERATED_DEPLOY_CONFIG))).toBe(false)
    expect(existsSync(join(routed, GENERATED_DEPLOY_CONFIG))).toBe(false)
  })

  it('reads its arguments', () => {
    expect(parseDeployArgs(['relay', '--extra-host', 'relay-cell', '--dry-run'])).toEqual({
      service: 'relay',
      extraHosts: ['relay-cell'],
      vars: {},
      dryRun: true
    })
    expect(parseDeployArgs(['push', '--var', 'PUBLIC_URL=https://push.{domain}?a=b']).vars).toEqual({
      PUBLIC_URL: 'https://push.{domain}?a=b'
    })
    expect(() => parseDeployArgs(['push', '--var', 'lower=x'])).toThrow(/unknown argument/)
    expect(() => parseDeployArgs(['nope'])).toThrow(/usage/)
  })
})

describe('the Blackfish hosts', () => {
  it('put every service on https at <service>.<domain>', () => {
    for (const service of BLACKFISH_SERVICES) {
      expect(blackfishServiceUrl(service, DOMAIN)).toBe(`https://${service}.${DOMAIN}`)
      expect(blackfishHostname(service, DOMAIN)).toBe(`${service}.${DOMAIN}`)
    }
    expect(blackfishJwksUrl(DOMAIN)).toBe(`https://login.${DOMAIN}/.well-known/jwks.json`)
  })

  it('take only a bare domain name', () => {
    expect(blackfishDomain(' Example.TEST. ')).toBe('example.test')
    for (const bad of [undefined, '', 'example', 'https://example.test', 'example.test/x']) {
      expect(() => blackfishDomain(bad), String(bad)).toThrow(/bare domain/)
    }
  })
})
