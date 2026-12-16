// BAD-1895: which sign-in pages a client opens follows the provider and the configured domain, never a
// Blackfish domain written in the code.
import { describe, expect, it } from 'vitest'
import { isOrcaCloudSignInPage, orcaCloudSignInSites } from '../orca-account-server-sign-in'

const UPSTREAM = 'https://login.onorca.dev/server-sign-in?code=AAAA-BBBB'
const OURS = 'https://login.blackfish.example/server-sign-in?code=AAAA-BBBB'

describe('orca cloud sign-in sites', () => {
  it('with no domain known, only upstream page opens, as before', () => {
    const sites = orcaCloudSignInSites({})
    expect(isOrcaCloudSignInPage(UPSTREAM, null, sites)).toBe(true)
    expect(isOrcaCloudSignInPage(OURS, null, sites)).toBe(false)
    expect(isOrcaCloudSignInPage(UPSTREAM)).toBe(true)
  })

  it('a domain with no provider saved opens both, since paired computers may use either', () => {
    const sites = orcaCloudSignInSites({ forkCloudDomain: 'Blackfish.Example' })
    expect(sites.blackfishLoginUrl).toBe('https://login.blackfish.example')
    expect(isOrcaCloudSignInPage(UPSTREAM, null, sites)).toBe(true)
    expect(isOrcaCloudSignInPage(OURS, null, sites)).toBe(true)
  })

  it('a saved provider keeps to that one; none opens nothing', () => {
    const domain = { forkCloudDomain: 'blackfish.example' }
    const blackfish = orcaCloudSignInSites({ ...domain, forkCloudProvider: 'blackfish' })
    expect(isOrcaCloudSignInPage(OURS, null, blackfish)).toBe(true)
    expect(isOrcaCloudSignInPage(UPSTREAM, null, blackfish)).toBe(false)
    const orca = orcaCloudSignInSites({ ...domain, forkCloudProvider: 'orca' })
    expect(isOrcaCloudSignInPage(OURS, null, orca)).toBe(false)
    expect(isOrcaCloudSignInPage(UPSTREAM, null, orca)).toBe(true)
    const none = orcaCloudSignInSites({ ...domain, forkCloudProvider: 'none' })
    expect(isOrcaCloudSignInPage(OURS, null, none)).toBe(false)
    expect(isOrcaCloudSignInPage(UPSTREAM, null, none)).toBe(false)
  })

  it('refuses look-alikes: another host, userinfo, a longer host and plain http', () => {
    const sites = orcaCloudSignInSites({ forkCloudDomain: 'blackfish.example' })
    for (const url of [
      'https://login.blackfish.example.attacker.test/server-sign-in',
      'https://login.blackfish.example@attacker.test/server-sign-in',
      'http://login.blackfish.example/server-sign-in',
      'https://share.blackfish.example/server-sign-in'
    ]) {
      expect(isOrcaCloudSignInPage(url, null, sites)).toBe(false)
    }
  })
})
