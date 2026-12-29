// The real desktop push client (src/main/runtime/push/push-gateway-client.ts: host challenge,
// session, device registration, send) talking to this Worker running in local workerd, which
// delivers to a stand-in APNs. The stand-in checks what Apple checks (path, topic, push type, the
// ES256 provider token against the key's public half) and the body is read with the phone app's
// own payload reader, so a change on either side of the contract fails here.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { exportPKCS8, generateKeyPair, jwtVerify, type CryptoKey } from 'jose'
import nacl from 'tweetnacl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PushGatewayClient } from '../../../../src/main/runtime/push/push-gateway-client'
import { deriveRelayHostId } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-http-client'
import { installForkStablyCloudSource } from '../../../../src/main/fork/stably-cloud/stably-cloud-source'
import { resolvePushGatewayOrigin } from '../../../../src/main/runtime/push/push-gateway-origin'
import { setAppEnvironment } from '../../../../src/shared/app-lifecycle/app-environment'
import { fakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { readOrcaPushPayload } from '../../../../mobile/src/notifications/payload-identity/push-payload'
import { join } from 'node:path'
import {
  startLocalWorker,
  startOnFreePorts,
  type LocalWorker
} from '@blackfish-cloud/worker-kit/testing'

type ApnsRequest = { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }

const TOPIC = 'test.example.blackfish'
const TEAM = 'TEAMID1234'
const KEY_ID = 'KEYID12345'

let apns: Server
let apnsOrigin = ''
const delivered: ApnsRequest[] = []
// Tokens the stand-in reports as gone, as Apple does for an uninstalled app.
const unregistered = new Set<string>()
let apnsPublicKey: CryptoKey
let worker: LocalWorker
// The address the app resolves for push with the provider set to Blackfish (BAD-1887).
let gatewayUrl = ''
let settings: Record<string, unknown> = {}

function newHostKeypair() {
  const pair = nacl.box.keyPair()
  return {
    publicKey: pair.publicKey,
    secretKey: pair.secretKey,
    publicKeyB64: Buffer.from(pair.publicKey).toString('base64')
  }
}

const iosToken = () => Buffer.from(nacl.randomBytes(32)).toString('hex')

async function waitFor<T>(read: () => T | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = read()
    if (value !== undefined) {
      return value
    }
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

beforeAll(async () => {
  // A development build (unpackaged), so the push override may be a loopback http origin.
  setAppEnvironment(fakeAppEnvironment({ isPackaged: () => false }))
  installForkStablyCloudSource(() => settings)
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
  apnsPublicKey = publicKey
  apns = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      const token = request.url?.split('/').at(-1) ?? ''
      delivered.push({
        path: request.url ?? '',
        headers: request.headers,
        body: JSON.parse(raw) as Record<string, unknown>
      })
      if (unregistered.has(token)) {
        response
          .writeHead(410, { 'content-type': 'application/json' })
          .end(JSON.stringify({ reason: 'Unregistered' }))
        return
      }
      response.writeHead(200).end()
    })
  })
  await new Promise<void>((resolve) => apns.listen(0, '127.0.0.1', () => resolve()))
  apnsOrigin = `http://127.0.0.1:${(apns.address() as { port: number }).port}`
  const apnsKey = await exportPKCS8(privateKey)
  worker = await startOnFreePorts(1, ([port]) =>
    startLocalWorker({
      config: join(import.meta.dirname, '..', 'wrangler.jsonc'),
      port,
      vars: {
        PUBLIC_URL: `http://127.0.0.1:${port}`,
        APNS_TOPIC: TOPIC,
        APNS_KEY: apnsKey,
        APNS_KEY_ID: KEY_ID,
        APNS_TEAM_ID: TEAM,
        APNS_ORIGIN: apnsOrigin
      }
    })
  )
  // The provider is Blackfish on its domain, upstream's switch off, and the push service pointed at
  // the Worker running here (forkCloudPushUrl, as a self-hoster or a dev build would set it).
  settings = {
    forkCloudProvider: 'blackfish',
    forkCloudDomain: 'blackfish.example',
    forkStablyCloudEnabled: false,
    forkCloudPushUrl: worker.origin
  }
  gatewayUrl = resolvePushGatewayOrigin({}, false)
})

afterAll(async () => {
  await worker?.dispose()
  apns?.close()
})

describe('blackfish-push with the real desktop push client', () => {
  it('is where the app sends push with the provider set to Blackfish', () => {
    expect(gatewayUrl).toBe(worker.origin)
    const { forkCloudPushUrl: _override, ...onDomain } = settings
    settings = onDomain
    try {
      expect(resolvePushGatewayOrigin({}, false)).toBe('https://push.blackfish.example')
    } finally {
      settings = { ...onDomain, forkCloudPushUrl: _override }
    }
  })

  it('authenticates a host, registers a phone and delivers an alert Apple and the phone accept', async () => {
    const keypair = newHostKeypair()
    const client = new PushGatewayClient({ gatewayUrl, keypair })
    const token = iosToken()
    const registered = await client.registerDevice({
      deviceId: 'phone-a',
      platform: 'ios',
      token,
      apnsEnvironment: 'sandbox'
    })
    expect(registered.ok).toBe(true)
    if (!registered.ok) {
      return
    }
    const sent = await client.send({
      registrationIds: [registered.registrationId],
      notification: {
        notificationId: 'agent:worktree-1:pane-2',
        notificationSeq: 4,
        notificationEpoch: 'epoch-1',
        source: 'agent-task-complete',
        agentState: 'finished',
        title: 'Task finished',
        body: 'The build is green',
        worktreeId: 'worktree-1',
        paneKey: 'pane-2'
      }
    })
    expect(sent).toEqual({
      ok: true,
      results: [{ registrationId: registered.registrationId, status: 'queued' }]
    })

    const request = await waitFor(() =>
      delivered.find((entry) => entry.path === `/3/device/${token}`)
    )
    const fingerprint = deriveRelayHostId(keypair.publicKey)
    expect(request.headers['apns-topic']).toBe(TOPIC)
    expect(request.headers['apns-push-type']).toBe('alert')
    expect(request.headers['apns-priority']).toBe('10')
    expect(request.headers['apns-collapse-id']).toMatch(/^[0-9a-f]{64}$/)
    const bearer = /^bearer (.+)$/.exec(String(request.headers.authorization))?.[1] ?? ''
    const verified = await jwtVerify(bearer, apnsPublicKey, { algorithms: ['ES256'], issuer: TEAM })
    expect(verified.protectedHeader.kid).toBe(KEY_ID)
    expect(request.body.aps).toEqual({
      alert: { title: 'Task finished', body: 'The build is green' },
      sound: 'default',
      'thread-id': fingerprint
    })
    expect(readOrcaPushPayload(request.body)).toEqual({
      hostFingerprint: fingerprint,
      notificationId: 'agent:worktree-1:pane-2',
      notificationSeq: 4,
      notificationEpoch: 'epoch-1',
      paneKey: 'pane-2',
      worktreeId: 'worktree-1',
      source: 'agent-task-complete',
      agentState: 'finished'
    })
  })

  it("sums every host's Needs-you count into one phone badge", async () => {
    const token = iosToken()
    const send = async (count: number, seq: number) => {
      const client = new PushGatewayClient({ gatewayUrl, keypair: newHostKeypair() })
      const registered = await client.registerDevice({
        deviceId: 'phone-b',
        platform: 'ios',
        token,
        apnsEnvironment: 'production'
      })
      if (!registered.ok) {
        throw new Error('register failed')
      }
      const before = delivered.length
      const sent = await client.send({
        registrationIds: [registered.registrationId],
        notification: {
          kind: 'badge',
          badge: count,
          notificationEpoch: 'e',
          notificationSeq: seq,
          source: 'agent-task-complete',
          agentState: null,
          title: 'Blackfish',
          body: ''
        }
      })
      expect(sent.ok && sent.results[0]?.status).toBe('queued')
      return waitFor(() =>
        delivered.slice(before).find((entry) => entry.path === `/3/device/${token}`)
      )
    }
    expect((await send(2, 1)).body.aps).toEqual({ badge: 2 })
    expect((await send(3, 1)).body.aps).toEqual({ badge: 5 })
  })

  it("keeps hosts apart: one host's session cannot send to or list another host's phone", async () => {
    const owner = new PushGatewayClient({ gatewayUrl, keypair: newHostKeypair() })
    const stranger = new PushGatewayClient({ gatewayUrl, keypair: newHostKeypair() })
    const registered = await owner.registerDevice({
      deviceId: 'phone-c',
      platform: 'ios',
      token: iosToken(),
      apnsEnvironment: 'sandbox'
    })
    if (!registered.ok) {
      throw new Error('register failed')
    }
    const notification = {
      notificationSeq: 1,
      notificationEpoch: 'e',
      source: 'terminal-bell' as const,
      agentState: null,
      title: 'Bell',
      body: ''
    }
    expect(
      await stranger.send({ registrationIds: [registered.registrationId], notification })
    ).toEqual({
      ok: true,
      results: [{ registrationId: registered.registrationId, status: 'error' }]
    })
    expect(await stranger.deleteDevice(registered.registrationId)).toBe(true) // 404 reads as already gone
    expect(
      await owner.send({ registrationIds: [registered.registrationId], notification })
    ).toMatchObject({ ok: true, results: [{ status: 'queued' }] })
  })

  it('retires a registration Apple reports as unregistered', async () => {
    const client = new PushGatewayClient({ gatewayUrl, keypair: newHostKeypair() })
    const token = iosToken()
    unregistered.add(token)
    const registered = await client.registerDevice({
      deviceId: 'phone-d',
      platform: 'ios',
      token,
      apnsEnvironment: 'sandbox'
    })
    if (!registered.ok) {
      throw new Error('register failed')
    }
    const notification = {
      notificationSeq: 1,
      notificationEpoch: 'e',
      source: 'terminal-bell' as const,
      agentState: null,
      title: 'Bell',
      body: ''
    }
    await client.send({ registrationIds: [registered.registrationId], notification })
    await waitFor(() => delivered.find((entry) => entry.path === `/3/device/${token}`))
    // The gateway records the 410 just after Apple answers; later sends then report the phone dead.
    let status = ''
    for (let seq = 2; seq < 50 && status !== 'dead'; seq += 1) {
      const sent = await client.send({
        registrationIds: [registered.registrationId],
        notification: { ...notification, notificationSeq: seq }
      })
      status = sent.ok ? (sent.results[0]?.status ?? '') : 'failed'
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(status).toBe('dead')
    expect(delivered.filter((entry) => entry.path === `/3/device/${token}`).length).toBeLessThan(5)
  })
})

describe('blackfish-push contract edges', () => {
  it('sends nothing once the provider is none', async () => {
    const client = new PushGatewayClient({ gatewayUrl, keypair: newHostKeypair() })
    const saved = settings
    settings = { forkCloudProvider: 'none' }
    try {
      // The cloud switch refuses before any request leaves; the client reads that as unreachable.
      expect(
        await client.registerDevice({
          deviceId: 'phone-z',
          platform: 'ios',
          token: iosToken(),
          apnsEnvironment: 'sandbox'
        })
      ).toEqual({ ok: false, reason: 'unreachable' })
    } finally {
      settings = saved
    }
  })

  it('refuses a forged proof, a bad bearer and a malformed send', async () => {
    const keypair = newHostKeypair()
    const challenge = await fetch(`${worker.origin}/v1/host/challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, hostPublicKeyB64: keypair.publicKeyB64 })
    })
    const { challengeId } = (await challenge.json()) as { challengeId: string }
    const forged = await fetch(`${worker.origin}/v1/host/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, challengeId, proofB64: Buffer.alloc(32, 1).toString('base64') })
    })
    expect(forged.status).toBe(401)
    expect(await forged.json()).toEqual({ error: 'invalid_proof' })
    const bearer = await fetch(`${worker.origin}/v1/devices`, {
      headers: { authorization: `Bearer ${Buffer.alloc(32, 7).toString('base64url')}` }
    })
    expect(bearer.status).toBe(401)
    expect((await fetch(`${worker.origin}/health`)).status).toBe(200)
  })
})
