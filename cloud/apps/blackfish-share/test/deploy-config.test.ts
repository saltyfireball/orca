// BAD-1890: the deployed config is generated from the domain and checked before use.
import { describe, expect, it } from 'vitest'
// @ts-expect-error -- a plain .mjs script without types
import { checkDeployConfig, deployConfig } from '../scripts/deploy.mjs'

describe('deploy config', () => {
  it('routes share and feeds on the domain and points sign-in at its login host', () => {
    const config = deployConfig('example.test', 'db-id')
    expect(config.routes.map((route: { pattern: string }) => route.pattern)).toEqual(['share.example.test', 'feeds.example.test'])
    expect(config.vars).toMatchObject({ PUBLIC_ORIGIN: 'https://share.example.test', AUTH_ISSUER: 'https://login.example.test' })
    expect(() => checkDeployConfig(config, 'example.test')).not.toThrow()
  })

  it('refuses routes off the domain, a wrong first route and workers.dev', () => {
    const config = deployConfig('example.test', 'db-id')
    expect(() => checkDeployConfig({ ...config, routes: [...config.routes, { pattern: 'share.other.test' }] }, 'example.test')).toThrow()
    expect(() => checkDeployConfig({ ...config, routes: config.routes.slice(1) }, 'example.test')).toThrow()
    expect(() => checkDeployConfig({ ...config, workers_dev: true }, 'example.test')).toThrow()
  })
})
