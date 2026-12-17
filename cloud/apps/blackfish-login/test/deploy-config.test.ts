// BAD-1888: the deployed config comes from the environment, never from the repo.
import { describe, expect, it } from 'vitest'
// @ts-expect-error -- a plain .mjs script without types
import { deployConfig } from '../scripts/deploy-config.mjs'

const ENV = {
  BLACKFISH_CLOUD_DOMAIN: 'Blackfish.Example',
  BLACKFISH_LOGIN_ALLOWED_USERS: 'octo-owner',
  BLACKFISH_LOGIN_GITHUB_CLIENT_ID: 'Iv1.public'
}

describe('deploy config', () => {
  it('routes login.<domain> as a custom domain, with the issuer on it and workers.dev off', () => {
    const config = deployConfig(ENV, 'db-id')
    expect(config.routes).toEqual([{ pattern: 'login.blackfish.example', custom_domain: true }])
    expect(config.vars.ISSUER).toBe('https://login.blackfish.example')
    expect(config.vars.ALLOWED_GITHUB_USERS).toBe('octo-owner')
    expect(config.workers_dev).toBe(false)
    // Worker logs are kept (BAD-1930).
    expect(config.observability).toEqual({ enabled: true, head_sampling_rate: 1 })
    expect(config.d1_databases[0].database_id).toBe('db-id')
  })

  it('refuses to build without a domain, an allow-list or a GitHub client id', () => {
    for (const name of Object.keys(ENV)) {
      expect(() => deployConfig({ ...ENV, [name]: ' ' }, 'db-id')).toThrow(name)
    }
    expect(() => deployConfig({ ...ENV, BLACKFISH_CLOUD_DOMAIN: 'https://x.example/' }, 'db-id')).toThrow()
  })
})
