// BAD-1888: server sign-in (orca-cloud-server-sign-in-requests.ts): the host asks, a person approves in
// a browser after GitHub, the host's poll gets a code it alone can redeem.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { follow, formFields, pkce } from './browser'
import { startLoginWorker, type LoginWorker } from './harness'
import { postJson } from './sign-in'
import { WHERE_THE_CODE_IS } from '../src/server-sign-in'

let worker: LoginWorker
beforeAll(async () => {
  worker = await startLoginWorker()
  worker.github.user = { id: 31, login: 'octo-owner', email: 'owner@example.com' }
})
afterAll(async () => {
  await worker?.close()
})

type Started = { requestId: string; claimToken: string; userCode: string; verificationUrl: string }

async function start(challenge: string): Promise<Started> {
  const response = await postJson(worker, '/v1/server-sign-in/requests', {
    clientId: 'orca-desktop',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    state: 'srv-state',
    nonce: 'srv-nonce',
    scope: 'openid profile email offline_access',
    machineLabel: 'build-box',
    machinePlatform: 'linux',
    localProfileId: 'local-9'
  })
  expect(response.status).toBe(201)
  return (await response.json()) as Started
}

async function decide(started: Started, decision: 'approve' | 'deny'): Promise<Response> {
  const page = await (await fetch(started.verificationUrl)).text()
  expect(page).toContain('build-box')
  expect(page).toContain(started.userCode)
  // BAD-1949: the page says where the code shows, the app as well as a terminal.
  expect(page).toContain(WHERE_THE_CODE_IS)
  const landing = await follow(`${worker.url}/server-sign-in/start?code=${started.userCode}`, () => false)
  const approval = await landing.response.text()
  expect(approval).toContain('octo-owner')
  expect(approval).toContain(started.userCode)
  expect(approval).toContain(WHERE_THE_CODE_IS)
  const form = new URLSearchParams({ ...formFields(approval), decision })
  return fetch(`${worker.url}/server-sign-in/decide`, { method: 'POST', body: form })
}

const poll = async (started: Started) =>
  (await (await postJson(worker, '/v1/server-sign-in/requests/poll', started)).json()) as Record<string, string>

describe('server sign-in', () => {
  it('pending until approved, then one code the host redeems with its verifier', async () => {
    const { verifier, challenge } = pkce()
    const started = await start(challenge)
    expect(started.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    expect(await poll(started)).toEqual({ status: 'pending' })
    expect((await decide(started, 'approve')).status).toBe(200)
    const approved = await poll(started)
    expect(approved.status).toBe('approved')
    expect(await poll(started)).toEqual({ status: 'expired' })
    const session = await postJson(worker, '/v1/desktop/auth/session', {
      code: approved.code,
      codeVerifier: verifier,
      nonce: 'srv-nonce',
      redirectUri: approved.redirectUri,
      state: 'srv-state'
    })
    expect(session.status).toBe(200)
    expect(((await session.json()) as { cloud: { email: string } }).cloud.email).toBe('owner@example.com')
  })

  it('a denial reads as denied, and an approval form works once', async () => {
    const started = await start(pkce().challenge)
    const page = await (await follow(`${worker.url}/server-sign-in/start?code=${started.userCode}`, () => false)).response.text()
    const fields = formFields(page)
    const deny = await fetch(`${worker.url}/server-sign-in/decide`, { method: 'POST', body: new URLSearchParams({ ...fields, decision: 'deny' }) })
    expect(deny.status).toBe(200)
    expect(await poll(started)).toEqual({ status: 'denied' })
    const replay = await fetch(`${worker.url}/server-sign-in/decide`, { method: 'POST', body: new URLSearchParams({ ...fields, decision: 'approve' }) })
    expect(replay.status).toBe(400)
    expect(await poll(started)).toEqual({ status: 'denied' })
  })

  it('a wrong claim token learns nothing, and a closed request expires', async () => {
    const started = await start(pkce().challenge)
    const wrong = await postJson(worker, '/v1/server-sign-in/requests/poll', { requestId: started.requestId, claimToken: 'x' })
    expect(wrong.status).toBe(404)
    expect((await postJson(worker, '/v1/server-sign-in/requests/close', started)).status).toBe(200)
    expect(await poll(started)).toEqual({ status: 'expired' })
  })
})
