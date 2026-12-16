import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { blackfishBundleIdForDomain, blackfishIosIdentity, withBlackfishIosIdentity } =
  require('../../../plugins/fork/blackfish-ios-identity.js') as {
    blackfishBundleIdForDomain(domain: string): string
    blackfishIosIdentity(env: Record<string, string | undefined>): {
      bundleId: string
      name: string
      teamId: string | null
      buildNumber: string | null
    } | null
    withBlackfishIosIdentity(
      config: Record<string, unknown>,
      env: Record<string, string | undefined>
    ): { name?: string; ios?: Record<string, unknown> }
  }

const BLACKFISH = {
  EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'blackfish',
  EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: 'cloud.example'
}
const UPSTREAM = {
  name: 'Orca',
  ios: { bundleIdentifier: 'com.stably.orca.mobile', buildNumber: '1', infoPlist: { A: 1 } }
}

describe('blackfish-ios-identity', () => {
  it('derives the bundle id (the APNs topic) from the domain', () => {
    expect(blackfishBundleIdForDomain('cloud.example')).toBe('example.cloud.blackfish')
    expect(blackfishBundleIdForDomain(' A.B.Example ')).toBe('example.b.a.blackfish')
    expect(() => blackfishBundleIdForDomain('localhost')).toThrow(/not a domain/)
    expect(() => blackfishBundleIdForDomain('a..b')).toThrow(/not a domain/)
  })

  it('leaves upstream builds alone', () => {
    expect(blackfishIosIdentity({})).toBeNull()
    expect(blackfishIosIdentity({ EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: 'cloud.example' })).toBeNull()
    expect(blackfishIosIdentity({ EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'blackfish' })).toBeNull()
    expect(
      blackfishIosIdentity({ ...BLACKFISH, EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'orca' })
    ).toBeNull()
    expect(withBlackfishIosIdentity(UPSTREAM, {})).toBe(UPSTREAM)
  })

  it('gives a Blackfish build its own name, bundle id, team and build number', () => {
    const config = withBlackfishIosIdentity(UPSTREAM, {
      ...BLACKFISH,
      BLACKFISH_APPLE_TEAM_ID: 'ABCDE12345',
      BLACKFISH_IOS_BUILD_NUMBER: '20261216120000'
    })
    expect(config.name).toBe('Blackfish')
    expect(config.ios).toEqual({
      bundleIdentifier: 'example.cloud.blackfish',
      buildNumber: '20261216120000',
      appleTeamId: 'ABCDE12345',
      infoPlist: { A: 1, CFBundleDisplayName: 'Blackfish' }
    })
  })

  it('takes an override bundle id and name, and refuses bad values', () => {
    expect(
      blackfishIosIdentity({
        ...BLACKFISH,
        BLACKFISH_IOS_BUNDLE_ID: 'org.example.phone',
        BLACKFISH_IOS_APP_NAME: 'Pod'
      })
    ).toEqual({ bundleId: 'org.example.phone', name: 'Pod', teamId: null, buildNumber: null })
    expect(() =>
      blackfishIosIdentity({ ...BLACKFISH, BLACKFISH_IOS_BUNDLE_ID: 'nodots' })
    ).toThrow()
    expect(() => blackfishIosIdentity({ ...BLACKFISH, BLACKFISH_APPLE_TEAM_ID: 'short' })).toThrow()
    expect(() =>
      blackfishIosIdentity({ ...BLACKFISH, BLACKFISH_IOS_BUILD_NUMBER: '1.2' })
    ).toThrow()
  })
})
