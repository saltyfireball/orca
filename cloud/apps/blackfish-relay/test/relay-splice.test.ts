// A real desktop and a real phone client splice through this Worker running in local workerd.
// Desktop: a real runtime RPC server, the shipped director client (requestRelayAssignment), the
// shipped control client and the shipped relay data transport. Phone: the phone app's invite move
// through the director (resolvePairingInviteThroughDirector) and the shared relay RPC client the
// phone uses, which runs the end-to-end encrypted handshake with the desktop's key and calls it.
// The director and the cell are two hostnames on one Worker, as deployed: relay.localhost
// stands in for relay.<domain> and 127.0.0.1 for relay-cell.<domain>. Both are https, as the phone
// accepts nothing else, with wrangler's self-signed local certificate, trusted in this process only.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { OrcaRuntimeService } from '../../../../src/main/runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../../../src/main/runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../../../src/main/runtime/rpc/methods/host-management/status'
import { CloudRelayTransport } from '../../../../src/main/runtime/rpc/transports/relay-transport'
import { RelayControlClient } from '../../../../src/main/runtime/mobile-cloud-relay/control-channel/relay-control-client'
import {
  deriveRelayHostId,
  requestRelayAssignment
} from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-http-client'
import { parsePairingCode } from '../../../../src/shared/remote-runtime/pairing/pairing'
import { connectRelayRpcClient } from '../../../../src/shared/remote-runtime/relay/client/relay-rpc-client'
import { NODE_RELAY_CLIENT_PLATFORM } from '../../../../src/shared/remote-runtime/relay/client/node/node-relay-client-platform'
import { getOrcaCloudAuthConfig } from '../../../../src/main/orca-profiles/cloud-auth/profile-cloud-auth-config'
import { installForkStablyCloudSource } from '../../../../src/main/fork/stably-cloud/stably-cloud-source'
import { setAppEnvironment } from '../../../../src/shared/app-lifecycle/app-environment'
import { fakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { resolvePairingInviteThroughDirector } from '../../../../mobile/src/pairing/mobile-relay-invite-director'
import {
  createTestIssuer,
  startLocalWorker,
  startOnFreePorts,
  type LocalWorker,
  type TestIssuer
} from '@blackfish-cloud/worker-kit/testing'
import { startJwksServer } from './jwks-server'

const ISSUER = 'https://login.example.test'
let worker: LocalWorker
let issuer: TestIssuer
let jwks: { url: string; close: () => void }
let directorUrl = ''
let settings: Record<string, unknown> = {}
let cellUrl = ''
const cleanups: (() => Promise<void> | void)[] = []

beforeAll(async () => {
  // Trust the local Worker's self-signed certificate (loopback only, this test process only).
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  issuer = await createTestIssuer(ISSUER)
  jwks = await startJwksServer(issuer.jwks)
  setAppEnvironment(fakeAppEnvironment({ isPackaged: () => false }))
  worker = await startOnFreePorts(1, ([port]) =>
    startLocalWorker({
      config: join(import.meta.dirname, '..', 'wrangler.jsonc'),
      port,
      secure: true,
      vars: {
        ADMIN_SIGNING_KEY: 'local-test-admin-key-not-a-secret-0123456789',
        ADMIN_ISSUER: 'https://relay.example.test',
        RELAY_JWKS_URL: jwks.url,
        RELAY_AUTH_ISSUER: ISSUER,
        DIRECTOR_HOSTNAME: 'relay.localhost',
        DIRECTOR_EDGE_URL: `https://127.0.0.1:${port}`
      }
    })
  )
  // The provider is Blackfish on its domain, upstream's switch off, and the relay director pointed
  // at the Worker running here (forkCloudRelayUrl). The desktop takes the director from sign-in's
  // config, as it does when it asks for an assignment.
  installForkStablyCloudSource(() => settings)
  settings = {
    forkCloudProvider: 'blackfish',
    forkCloudDomain: 'blackfish.example',
    forkStablyCloudEnabled: false,
    forkCloudRelayUrl: `https://relay.localhost:${new URL(worker.origin).port}`
  }
  directorUrl = appDirectorUrl()
  cellUrl = worker.origin
})

afterAll(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await worker?.dispose()
  jwks?.close()
})

function appDirectorUrl(): string {
  const auth = getOrcaCloudAuthConfig({}, false, false)
  if (!auth.configured || !auth.config.relayDirectorUrl) {
    throw new Error('the app has no relay director for the provider')
  }
  return auth.config.relayDirectorUrl
}

// The relay token login mints for a signed-in desktop (BAD-1888): its account, and this host.
function relayToken(account: string, relayHostId: string): Promise<string> {
  return issuer.sign({
    sub: account,
    audience: 'orca-relay',
    purpose: 'host-control',
    prof: `profile-${account}`,
    relayHostId
  })
}

async function startDesktop(account: string) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'blackfish-relay-desktop-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: STATUS_METHODS
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const keypair = server.getE2EEKeypair()!
  const relayHostId = deriveRelayHostId(keypair.publicKey)
  const relayJwt = await relayToken(account, relayHostId)
  const assignment = await requestRelayAssignment({
    directorUrl,
    relayToken: relayJwt,
    relayHostId
  })
  let transport: CloudRelayTransport | null = null
  const closes: number[] = []
  const control = new RelayControlClient({
    cellUrl: assignment.cellUrl,
    relayJwt,
    relayHostId,
    assignmentEpoch: assignment.assignmentEpoch,
    identity: { userId: account, profileId: `profile-${account}`, organizationId: '' },
    keypair,
    appVersion: 'blackfish-relay-test',
    onConnectionOpen: (message) => void transport?.openConnection(message).catch(() => {}),
    onDrain: () => {},
    onClose: (code) => void closes.push(code)
  })
  const ack = await control.connect()
  transport = new CloudRelayTransport({
    cellUrl: assignment.cellUrl,
    relayHostId,
    generation: ack.generation
  })
  server
    .getMobileSocketWiring()!
    .attachTransport(transport, (socket) => transport!.metadataFor(socket))
  await transport.start()
  cleanups.push(async () => {
    await transport?.stop()
    control.closeNow()
  })
  return { server, keypair, relayHostId, relayJwt, assignment, control, closes }
}

describe('blackfish-relay: a desktop and a phone splice through the local Worker', () => {
  it('is the director the app uses with the provider set to Blackfish', () => {
    expect(directorUrl).toMatch(/^https:\/\/relay\.localhost:\d+$/)
    const saved = settings
    const { forkCloudRelayUrl: _override, ...onDomain } = saved
    try {
      settings = onDomain
      expect(appDirectorUrl()).toBe('https://relay.blackfish.example')
      settings = { forkCloudProvider: 'none' }
      expect(getOrcaCloudAuthConfig({}, false, false).configured).toBe(false)
    } finally {
      settings = saved
    }
  })

  it('assigns the host through the director, moves the phone to the cell and carries an encrypted RPC', async () => {
    const desktop = await startDesktop('github:1001')
    expect(desktop.assignment.cellUrl).toBe(cellUrl)

    // The pairing offer the desktop shows: a device and its token, plus a relay invite for it.
    const offer = desktop.server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Test phone'
    })
    if (!offer.available) {
      throw new Error('pairing unavailable')
    }
    const pairing = parsePairingCode(offer.pairingUrl)!
    desktop.server.getDeviceRegistry()!.setRelayBinding(offer.deviceId, {
      relayHostId: desktop.relayHostId,
      relayDeviceId: offer.deviceId,
      ownerIdentityKey: 'test-owner'
    })
    const invite = await desktop.control.createInvite(offer.deviceId)

    // The phone dials the director it was handed and is moved to the host's cell.
    const moved = await resolvePairingInviteThroughDirector({
      relay: {
        v: 1,
        directorUrl,
        cellUrl: directorUrl,
        assignmentEpoch: 0,
        relayHostId: desktop.relayHostId,
        inviteToken: invite.inviteToken,
        inviteExpiresAt: invite.expiresAt,
        e2eeFraming: 2
      } as never,
      // relay.localhost resolves to ::1 first; the local Worker listens on 127.0.0.1.
      createSocket: (url) => new WebSocket(url, { family: 4 }) as unknown as globalThis.WebSocket
    })
    expect(moved.cellUrl).toBe(cellUrl)

    const phone = connectRelayRpcClient({
      platform: NODE_RELAY_CLIENT_PLATFORM,
      endpoint: { cellUrl: moved.cellUrl, relayHostId: desktop.relayHostId },
      credential: invite.inviteToken,
      expectedCredentialKind: 'invite',
      authCredential: { kind: 'token', deviceToken: pairing.deviceToken },
      desktopPublicKeyB64: pairing.publicKeyB64,
      requestTimeoutMs: 15_000
    })
    cleanups.push(() => phone.close())
    const status = await phone.sendRequest('status.get', { probe: true })
    expect(status.ok).toBe(true)
  })

  it('refuses a relay token for another host, and one not signed by the login service', async () => {
    const desktop = await startDesktop('github:2002')
    const other = await relayToken('github:2002', 'AAAAAAAAAAAAAAAA')
    await expect(
      requestRelayAssignment({ directorUrl, relayToken: other, relayHostId: desktop.relayHostId })
    ).rejects.toMatchObject({ statusCode: 403 })
    const forger = await createTestIssuer(ISSUER)
    const forged = await forger.sign({
      sub: 'github:2002',
      audience: 'orca-relay',
      purpose: 'host-control',
      prof: 'p',
      relayHostId: desktop.relayHostId
    })
    await expect(
      requestRelayAssignment({ directorUrl, relayToken: forged, relayHostId: desktop.relayHostId })
    ).rejects.toMatchObject({ statusCode: 401 })
  })
})
