// Cloud provider (BAD-1887): through the real entry points of each hosted service, with the
// provider blackfish every address the app calls is <service>.<its domain> (example.test here);
// orca keeps upstream's addresses; none, or blackfish with no domain, calls nothing. A saved
// forkCloudProvider wins over forkStablyCloudEnabled.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const netFetch = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.0.0' },
  net: { fetch: netFetch }
}))

import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE,
  BLACKFISH_DESKTOP_CLIENT_ID,
  FORK_STABLY_CLOUD_OFF_MESSAGE,
  forkCloudProvider,
  type ForkStablyCloudSettings
} from '../../../shared/fork/stably-cloud'
import { resolveArtifactCloudApiUrl } from '../../artifacts/artifact-cloud-config'
import { resolveConnectorOrigin } from '../../connector-cloud/connector-origin'
import { connectCurrentOrcaProfile } from '../../orca-profiles/cloud-auth/profile-cloud-service'
import {
  getOrcaCloudAuthConfig,
  getOrcaPushGatewayUrl
} from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { fetchPluginInstallStats } from '../../plugins/catalog/plugin-install-stats-service'
import { createPushHostKeypair } from '../../runtime/push/push-host-challenge-fixtures'
import { PushGatewayClient } from '../../runtime/push/push-gateway-client'
import { fetchNudge } from '../../updater/nudges/nudge-campaign'
import { fetchChangelog } from '../../updater/releases/updater-changelog'
import { installForkStablyCloudSource } from './stably-cloud-source'

const globalFetch = vi.fn()
const DOMAIN = 'blackfish.example.test'
const BLACKFISH = { forkCloudProvider: 'blackfish', forkCloudDomain: DOMAIN } as const

function requested(): string[] {
  return [...netFetch.mock.calls, ...globalFetch.mock.calls].map((call) =>
    String(call[0] instanceof Request ? call[0].url : call[0])
  )
}

function settingsAre(settings: ForkStablyCloudSettings): void {
  installForkStablyCloudSource(() => settings)
}

let userDataPath = ''

beforeEach(() => {
  netFetch.mockReset()
  globalFetch.mockReset()
  netFetch.mockResolvedValue(new Response('[]', { status: 200 }))
  globalFetch.mockResolvedValue(new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', globalFetch)
  installFakeAppEnvironment({ isPackaged: () => true })
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-cloud-provider-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  installFakeAppEnvironment()
  installForkStablyCloudSource(() => undefined)
  rmSync(userDataPath, { recursive: true, force: true })
})

async function everyServiceCall(): Promise<{ signInPage: string; addresses: string[] }> {
  const openBrowser = vi.fn(async (_url: string) => {
    throw new Error('stop here')
  })
  await connectCurrentOrcaProfile(userDataPath, openBrowser)
  const client = new PushGatewayClient({
    gatewayUrl: getOrcaPushGatewayUrl({}),
    keypair: createPushHostKeypair()
  })
  await client.registerDevice({ deviceId: 'd1', platform: 'ios', token: 'tok' })
  await fetchNudge()
  await fetchChangelog('1.0.1', '1.0.0').catch(() => null)
  await new PluginKillListService({ pluginsDataDir: userDataPath }).refresh().catch(() => null)
  await fetchPluginInstallStats().catch(() => null)
  const auth = getOrcaCloudAuthConfig({})
  if (!auth.configured) {
    throw new Error(auth.setupMessage)
  }
  return {
    signInPage: openBrowser.mock.calls[0]![0],
    addresses: [
      ...requested(),
      resolveArtifactCloudApiUrl(),
      resolveConnectorOrigin({}, true),
      auth.config.relayDirectorUrl,
      auth.config.connectorTokenEndpoint,
      auth.config.relayTokenEndpoint
    ]
  }
}

const hostsOf = (urls: string[]): Set<string> => new Set(urls.map((url) => new URL(url).hostname))

describe('the provider blackfish', () => {
  it("sends every hosted service call to <service>.<the provider's domain>", async () => {
    settingsAre(BLACKFISH)
    const { signInPage, addresses } = await everyServiceCall()
    expect(new URL(signInPage).hostname).toBe(`login.${DOMAIN}`)
    expect(new URL(signInPage).searchParams.get('client_id')).toBe(BLACKFISH_DESKTOP_CLIENT_ID)
    expect(hostsOf(addresses)).toEqual(
      new Set(
        ['login', 'push', 'feeds', 'share', 'connector', 'relay'].map((name) => `${name}.${DOMAIN}`)
      )
    )
  })

  it('wins over a saved forkStablyCloudEnabled', async () => {
    settingsAre({ ...BLACKFISH, forkStablyCloudEnabled: false })
    expect(resolveArtifactCloudApiUrl()).toBe(`https://share.${DOMAIN}`)
  })

  it("takes a self-hoster's override address per service, and refuses a plain http one", () => {
    settingsAre({
      ...BLACKFISH,
      forkCloudShareUrl: 'https://share.example.test',
      forkCloudConnectorUrl: 'http://connector.example.test'
    })
    expect(resolveArtifactCloudApiUrl()).toBe('https://share.example.test')
    expect(resolveConnectorOrigin({}, true)).toBe(`https://connector.${DOMAIN}`)
  })

  it('refuses an Orca share address, which is not a first-party host for Blackfish', () => {
    settingsAre(BLACKFISH)
    expect(() => resolveArtifactCloudApiUrl('https://share.onorca.dev')).toThrow(/own host/)
  })
})

describe('the provider orca', () => {
  it("keeps upstream's addresses, and ignores Blackfish override settings", async () => {
    settingsAre({ forkCloudProvider: 'orca', forkCloudShareUrl: 'https://share.example.test' })
    const { signInPage, addresses } = await everyServiceCall()
    expect(new URL(signInPage).hostname).toBe('login.onorca.dev')
    expect(new URL(signInPage).searchParams.get('client_id')).toBe('orca-desktop')
    expect(hostsOf(addresses)).toEqual(
      new Set([
        'login.onorca.dev',
        'push.onorca.dev',
        'orca.dev',
        'share.onorca.dev',
        'connector.orca.dev',
        'relay.onorca.dev'
      ])
    )
    expect(() => resolveArtifactCloudApiUrl(`https://share.${DOMAIN}`)).toThrow(/own host/)
  })

  it('is what a saved forkStablyCloudEnabled true means', () => {
    settingsAre({ forkStablyCloudEnabled: true })
    expect(resolveArtifactCloudApiUrl()).toBe('https://share.onorca.dev')
  })
})

describe('the provider blackfish with no domain', () => {
  it('is not configured and calls nothing, even with a service override', async () => {
    settingsAre({ forkCloudProvider: 'blackfish', forkCloudShareUrl: 'https://share.example.test' })
    const openBrowser = vi.fn(async (_url: string) => {})
    const result = await connectCurrentOrcaProfile(userDataPath, openBrowser)
    expect(result.status).toBe('unconfigured')
    expect(result.auth.setupMessage).toBe(BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE)
    expect(openBrowser).not.toHaveBeenCalled()
    expect(await fetchNudge()).toBeNull()
    await expect(fetchPluginInstallStats()).rejects.toThrow(BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE)
    expect(() => resolveArtifactCloudApiUrl()).toThrow(BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE)
    expect(requested()).toEqual([])
  })

  it('refuses a domain that is not a bare domain name', () => {
    settingsAre({ forkCloudProvider: 'blackfish', forkCloudDomain: 'https://example.test/x' })
    expect(() => resolveArtifactCloudApiUrl()).toThrow(BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE)
  })
})

describe('the provider none', () => {
  it('calls nothing, saved as the provider or as forkStablyCloudEnabled false', async () => {
    for (const settings of [
      { forkCloudProvider: 'none' as const, forkStablyCloudEnabled: true },
      { forkStablyCloudEnabled: false }
    ]) {
      settingsAre(settings)
      const openBrowser = vi.fn(async (_url: string) => {})
      const result = await connectCurrentOrcaProfile(userDataPath, openBrowser)
      expect(result.status).toBe('unconfigured')
      expect(openBrowser).not.toHaveBeenCalled()
      const client = new PushGatewayClient({
        gatewayUrl: getOrcaPushGatewayUrl({}),
        keypair: createPushHostKeypair()
      })
      await client.registerDevice({ deviceId: 'd1', platform: 'ios', token: 'tok' })
      expect(await fetchNudge()).toBeNull()
      expect(await fetchChangelog('1.0.1', '1.0.0')).toBeNull()
      await expect(fetchPluginInstallStats()).rejects.toThrow(FORK_STABLY_CLOUD_OFF_MESSAGE)
      expect(() => resolveArtifactCloudApiUrl()).toThrow(FORK_STABLY_CLOUD_OFF_MESSAGE)
      expect(() => resolveConnectorOrigin({}, true)).toThrow(FORK_STABLY_CLOUD_OFF_MESSAGE)
    }
    expect(requested()).toEqual([])
  })
})

describe('the provider reader', () => {
  it('reads a saved provider, then a saved switch, then the build default', () => {
    expect(forkCloudProvider({ forkCloudProvider: 'none' }, 'orca')).toBe('none')
    expect(forkCloudProvider({ forkStablyCloudEnabled: true }, 'none')).toBe('orca')
    expect(forkCloudProvider({ forkStablyCloudEnabled: false }, 'blackfish')).toBe('none')
    expect(forkCloudProvider({ forkCloudProvider: 'other' }, 'blackfish')).toBe('blackfish')
    expect(forkCloudProvider(undefined, 'orca')).toBe('orca')
  })
})
