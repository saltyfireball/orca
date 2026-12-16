// BAD-1889 (FORK.md "Blackfish Cloud connector"): which connector a host builds, by provider.
import { afterEach, describe, expect, it } from 'vitest'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkConnectorCloudAccess } from './blackfish-connector-access'

const KEY = `bfk_${'a'.repeat(43)}`
const OTHER_KEY = `bfk_${'b'.repeat(43)}`
const SIGNED_IN = {
  configured: true,
  config: {
    authBaseUrl: 'https://login.example.test',
    apiBaseUrl: 'https://api.example.test',
    clientId: 'desktop'
  }
} as never
const NOT_CONFIGURED = { configured: false } as never

let settings: Record<string, unknown> = {}
installForkStablyCloudSource(() => settings)
afterEach(() => {
  settings = {}
})

const access = (auth = SIGNED_IN, env: NodeJS.ProcessEnv = {}) =>
  forkConnectorCloudAccess(auth, '/tmp/unused-profile', env, true)

describe('forkConnectorCloudAccess', () => {
  it('keeps upstream exactly when the provider is Orca, and builds none when it is none', () => {
    settings = { forkStablyCloudEnabled: true, forkBlackfishConnectorHostKey: KEY }
    expect(access()?.origin).toBe('https://connector.orca.dev')
    expect(access(NOT_CONFIGURED)).toBeNull()
    settings = { forkCloudProvider: 'none', forkBlackfishConnectorHostKey: KEY }
    expect(access()).toBeNull()
    settings = { forkStablyCloudEnabled: false }
    expect(access()).toBeNull()
  })

  it('uses the host key on the Blackfish domain, with no sign-in configured', async () => {
    settings = {
      forkCloudProvider: 'blackfish',
      forkCloudDomain: 'blackfish.example',
      forkBlackfishConnectorHostKey: KEY
    }
    const built = access(NOT_CONFIGURED)
    expect(built?.origin).toBe('https://connector.blackfish.example')
    const account = built!.account()
    expect(account).toMatch(/^blackfish-key:[0-9a-f]{24}$/)
    expect(account).not.toContain(KEY.slice(4))
    expect(await built!.mintFor(account!)()).toMatchObject({
      ok: true,
      value: { connectorToken: KEY }
    })

    // A changed key is another account: the old client's mint is refused.
    settings = { ...settings, forkBlackfishConnectorHostKey: OTHER_KEY }
    expect(built!.account()).not.toBe(account)
    expect(await built!.mintFor(account!)()).toMatchObject({ ok: false, status: 401 })
    // Back to Orca: no Blackfish token is minted at all.
    settings = { forkCloudProvider: 'orca', forkBlackfishConnectorHostKey: OTHER_KEY }
    expect(built!.account()).toBeNull()
  })

  it('signs in to the Blackfish connector without a key, and calls nothing without a domain', () => {
    settings = { forkCloudProvider: 'blackfish', forkCloudDomain: 'blackfish.example' }
    expect(access()?.origin).toBe('https://connector.blackfish.example')
    expect(access(NOT_CONFIGURED)).toBeNull()
    settings = { forkCloudProvider: 'blackfish', forkBlackfishConnectorHostKey: KEY }
    expect(access()).toBeNull()
    settings = {
      forkCloudProvider: 'blackfish',
      forkCloudDomain: 'not a domain',
      forkBlackfishConnectorHostKey: KEY
    }
    expect(access()).toBeNull()
  })

  it('ignores a malformed key', () => {
    settings = {
      forkCloudProvider: 'blackfish',
      forkCloudDomain: 'blackfish.example',
      forkBlackfishConnectorHostKey: 'not-a-key'
    }
    expect(access(NOT_CONFIGURED)).toBeNull()
  })
})
