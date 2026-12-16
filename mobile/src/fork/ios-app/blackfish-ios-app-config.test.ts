// BAD-1892: the real Expo config (app.json through app.config.js, as `expo prebuild` reads it) of a
// Blackfish provider build is the Blackfish app, and its bundle id is the APNs topic the real
// blackfish-push deploy gives push.<domain>, so a push from our gateway reaches this app.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deployVars } from '../../../../cloud/packages/blackfish-worker-kit/src/deploy'

type IosConfig = {
  bundleIdentifier?: string
  appleTeamId?: string
  buildNumber?: string
  requireFullScreen?: boolean
  infoPlist: Record<string, unknown>
  entitlements: Record<string, unknown>
}

const require = createRequire(import.meta.url)
const { getConfig } = require(
  require.resolve('@expo/config', { paths: [require.resolve('expo')] })
) as {
  getConfig(
    root: string,
    options: { skipSDKVersionRequirement: boolean }
  ): { exp: { name: string; ios: IosConfig } }
}
const liveActivity = require('../../../plugins/fork/ios-agent-live-activity.js') as {
  internals: { appGroupFor(bundleId: string): string }
}
const MOBILE_ROOT = join(import.meta.dirname, '..', '..', '..')
const PUSH_PACKAGE = join(MOBILE_ROOT, '..', 'cloud', 'apps', 'blackfish-push', 'package.json')
const DOMAIN = 'cloud.example'
const ENV_KEYS = [
  'EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER',
  'EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN',
  'BLACKFISH_APPLE_TEAM_ID',
  'BLACKFISH_IOS_BUILD_NUMBER',
  'BLACKFISH_IOS_BUNDLE_ID',
  'BLACKFISH_IOS_APP_NAME',
  'ORCA_IOS_APS_ENVIRONMENT'
]
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = saved[key]
    }
  }
})

function readConfig(env: Record<string, string>) {
  for (const key of ENV_KEYS) {
    delete process.env[key]
  }
  Object.assign(process.env, env)
  return getConfig(MOBILE_ROOT, { skipSDKVersionRequirement: true }).exp
}

/** The APNS_TOPIC blackfish-push's deploy script sets for a domain. */
function pushWorkerTopic(domain: string): string {
  const deploy = JSON.parse(readFileSync(PUSH_PACKAGE, 'utf8')).scripts.deploy as string
  const template = /--var APNS_TOPIC=(\S+)/.exec(deploy)?.[1]
  expect(template).toBeDefined()
  return deployVars({ APNS_TOPIC: template! }, domain).APNS_TOPIC
}

describe('the Blackfish iPhone app config', () => {
  it('is the Blackfish app, signed by the given team, with production push', () => {
    const exp = readConfig({
      EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'blackfish',
      EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: DOMAIN,
      BLACKFISH_APPLE_TEAM_ID: 'ABCDE12345',
      BLACKFISH_IOS_BUILD_NUMBER: '20261216120000',
      ORCA_IOS_APS_ENVIRONMENT: 'production'
    })
    expect(exp.name).toBe('Blackfish')
    expect(exp.ios.bundleIdentifier).toBe('example.cloud.blackfish')
    expect(exp.ios.appleTeamId).toBe('ABCDE12345')
    expect(exp.ios.buildNumber).toBe('20261216120000')
    expect(exp.ios.infoPlist.CFBundleDisplayName).toBe('Blackfish')
    expect(exp.ios.entitlements['aps-environment']).toBe('production')
    // Nothing in the config asks iOS for a fixed-size window: on a foldable the app fills the display.
    expect(exp.ios.requireFullScreen).not.toBe(true)
    expect(exp.ios.infoPlist.UIRequiresFullScreen).toBeUndefined()
  })

  it('has the bundle id push.<domain> sends to', () => {
    const exp = readConfig({
      EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'blackfish',
      EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: DOMAIN
    })
    expect(exp.ios.bundleIdentifier).toBe(pushWorkerTopic(DOMAIN))
  })

  it('gives the agents widget the App Group group.<bundle id>.blackfish', () => {
    const exp = readConfig({
      EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'blackfish',
      EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: DOMAIN
    })
    expect(liveActivity.internals.appGroupFor(exp.ios.bundleIdentifier!)).toBe(
      'group.example.cloud.blackfish.blackfish'
    )
  })

  it('stays upstream Orca without the Blackfish provider', () => {
    const exp = readConfig({ EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: DOMAIN })
    expect(exp.name).toBe('Orca')
    expect(exp.ios.bundleIdentifier).toBe('com.stably.orca.mobile')
    expect(exp.ios.appleTeamId).toBeUndefined()
  })
})
