// BAD-1935: the pairing provider the relay installer gives the runtime (what a pairing offer mints
// through), over the real DesktopRelayService, relay auth context, session store and capability
// refresh, against the local stateful cloud server. The saved session predates the
// service granting relay.use; the server's capabilities now carry it. Only the Relay broker (the
// director and cell connection) and the network routes are stood in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkOrcaProfileToCloud } from '../../orca-profiles/cloud-auth/profile-cloud-index'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import {
  readCloudSession,
  signInCloudSession
} from '../../orca-profiles/cloud-session/profile-cloud-session-owner'
import {
  LocalStatefulCloudServer,
  SLEEP_FIXTURE_USER
} from '../../orca-profiles/cloud-session/local-stateful-cloud-server.test-fixture'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { MobileRelayPairingProvider } from '../../runtime/rpc/server/runtime-rpc-pairing-types'
import { DesktopRelayService } from '../../runtime/mobile-cloud-relay/desktop-relay-service'
import { createDesktopRelayServiceInstaller } from '../../runtime/mobile-cloud-relay/desktop-relay-service-installer'

vi.mock('../../runtime/mobile-cloud-relay/session-lifecycle/relay-session-broker', async () => {
  const { ReconnectingRelayBroker: Broker } =
    await import('../../runtime/mobile-cloud-relay/testing/reconnecting-relay-broker.test-fixture')
  class RelaySessionBroker {
    readonly line = new Broker()
    readonly hostId = this.line.hostId
    readonly ownerIdentityKey = this.line.ownerIdentityKey
    readonly endpoint = this.line.endpoint
    readonly controlRecovery = null
    readonly controlFailure = null
    static async connect(): Promise<RelaySessionBroker> {
      return new RelaySessionBroker()
    }
    isLive(): boolean {
      return this.line.isLive()
    }
    closeNow(): void {
      this.line.closeNow()
    }
    async createPairingRelay(relayDeviceId: string) {
      return { relay: await this.line.createPairingRelay(relayDeviceId), now: () => Date.now() }
    }
  }
  return { RelaySessionBroker }
})
vi.mock('../../runtime/mobile-cloud-relay/relay-network-routes', () => ({
  createRelayNetworkRoutes: () => ({})
}))
vi.mock('../../runtime/mobile-cloud-relay/region-selection/relay-region-preference-reader', () => ({
  createRelayRegionPreferenceReader: () => ({})
}))

const ENV_KEYS = [
  'ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION',
  'ORCA_CLOUD_API_URL',
  'ORCA_CLOUD_CLIENT_ID'
] as const

/** A signed-in profile whose saved capabilities have no relay.use (signed in before the grant). */
function seedSessionWithoutRelay(userDataPath: string, refreshToken: string): void {
  const active = ensureActiveOrcaProfile(userDataPath)
  const capabilities = { flags: {}, refreshedAt: 1_700_000_000_000 }
  signInCloudSession(active.profile.id, userDataPath, {
    accessToken: 'at_gen_1',
    refreshToken,
    // ast-grep-ignore: test-no-wall-clock -- the saved access token must read as unexpired so the relay reads it as saved
    expiresAt: Date.now() + 3_600_000,
    cloud: SLEEP_FIXTURE_USER,
    organizations: [],
    capabilities
  })
  linkOrcaProfileToCloud(active.profile.id, SLEEP_FIXTURE_USER, userDataPath, capabilities)
}

function createService(
  server: LocalStatefulCloudServer,
  userDataPath: string
): DesktopRelayService {
  const runtimeRpc = {
    getE2EEKeypair: () => ({
      publicKey: new Uint8Array(32),
      secretKey: new Uint8Array(32),
      publicKeyB64: ''
    }),
    getMobileSocketWiring: () => ({}),
    getRelayRevokeOutbox: () => ({ pendingFor: () => [] }),
    getDeviceRegistry: () => ({
      listDevices: () => [],
      getDevice: () => null,
      getMobilePairingConnectionMode: () => 'automatic'
    }),
    getBotShareDevices: () => null,
    isRelayClientDevice: () => true
  }
  return new DesktopRelayService({
    authConfig: server.authConfig(),
    userDataPath,
    appVersion: '1.2.3',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub covers every runtime RPC member the service and its demand ledger call.
    runtimeRpc: runtimeRpc as unknown as OrcaRuntimeRpcServer,
    onStatus: () => {}
  })
}

/** Installs the service as the runtime's Relay pairing provider, as relay-host-install does. */
async function installProvider(service: DesktopRelayService): Promise<MobileRelayPairingProvider> {
  let provider: MobileRelayPairingProvider | null = null
  const installer = createDesktopRelayServiceInstaller({
    runtimeRpc: { setMobileRelayPairingProvider: (next) => (provider = next) },
    whenNetworkReady: Promise.resolve(),
    isFenced: () => false,
    create: () => service,
    onInstalled: () => {}
  })
  expect(await installer.ensure()).toBe(true)
  if (!provider) {
    throw new Error('expected the installer to set the pairing provider')
  }
  return provider
}

describe('Relay pairing re-reads the account capabilities when Relay is not included', () => {
  let server: LocalStatefulCloudServer
  let userDataPath: string
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {}

  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key]
    }
    server = new LocalStatefulCloudServer()
    await server.start()
    process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = '1'
    process.env.ORCA_CLOUD_API_URL = server.baseUrl
    process.env.ORCA_CLOUD_CLIENT_ID = 'orca-desktop'
    userDataPath = mkdtempSync(join(tmpdir(), 'relay-entitlement-refresh-'))
  })

  afterEach(async () => {
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
  })

  it('mints a Relay invite once the service grants relay.use, and re-reads at most once per window', async () => {
    seedSessionWithoutRelay(userDataPath, 'rt_gen_1')
    const first = createService(server, userDataPath)
    try {
      const provider = await installProvider(first)
      await expect(provider.createPairingRelay('phone-1')).resolves.toMatchObject({
        relay: { inviteToken: 'invite-phone-1' }
      })
    } finally {
      first.stop()
    }
    expect(server.capabilitiesRefreshCount).toBe(1)
    const profileId = ensureActiveOrcaProfile(userDataPath).profile.id
    const saved = readCloudSession(profileId, userDataPath)
    if (saved.status !== 'found') {
      throw new Error('expected the refreshed session to be saved')
    }
    expect(saved.session.capabilities.flags['relay.use']).toBe(true)

    // Taken away again at once: a Retry inside the window is refused without another read.
    seedSessionWithoutRelay(userDataPath, saved.session.refreshToken)
    const second = createService(server, userDataPath)
    try {
      const provider = await installProvider(second)
      await expect(provider.createPairingRelay('phone-2')).rejects.toThrow('relay_not_entitled')
    } finally {
      second.stop()
    }
    expect(server.capabilitiesRefreshCount).toBe(1)
  })
})
