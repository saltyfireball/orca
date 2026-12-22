// BAD-1888: relay and connector tokens carry the claims upstream's relay and connector-wake verify
// (cloud/apps/relay/src/authentication/relay-token-verifier.ts, connector-wake/src/jwt.ts), and a host
// belongs to one account.
import { createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startLoginWorker, type LoginWorker } from './harness'
import { postJson, signInAs, type SessionAnswer } from './sign-in'

let worker: LoginWorker
beforeAll(async () => {
  // BAD-2003's invited accounts sign in too: more browser legs than the deployed per-IP limit.
  worker = await startLoginWorker({ allowedUsers: 'host-owner, id:9002', rateLimits: { SIGN_IN_IP_LIMIT: 100 } })
})
afterAll(async () => {
  await worker?.close()
})

const OWNER = { id: 9001, login: 'Host-Owner', email: 'host@example.com' }
const OTHER = { id: 9002, login: 'other-person', email: 'other@example.com' }

type Host = { relayHostId: string; hostPublicKeyB64: string; privateKey: KeyObject }

function hostKey(): Host {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return {
    relayHostId: createHash('sha256').update(raw).digest('base64url').slice(0, 16),
    hostPublicKeyB64: raw.toString('base64'),
    privateKey
  }
}

/** What the request names: the host id and its public key, never the private key. */
const shown = (host: Host) => ({ relayHostId: host.relayHostId, hostPublicKeyB64: host.hostPublicKeyB64 })

type Challenge = { nonce: string; serverPublicKeyB64: string; expiresAt: number }

/** BAD-1925: asks without proof and returns the challenge the Worker answers with (428). */
async function challengeFor(host: Host, accessToken: string): Promise<Challenge> {
  const response = await postJson(worker, RELAY_TOKEN, shown(host), accessToken)
  expect(response.status).toBe(428)
  const body = (await response.json()) as { error: string; challenge: Challenge }
  expect(body.error).toBe('host_proof_required')
  return body.challenge
}

/** The host's answer: HMAC-SHA256(X25519(host secret, challenge key), label | nonce | host id). */
function answer(host: Host, challenge: Challenge, privateKey = host.privateKey): { nonce: string; proof: string } {
  const serverKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(challenge.serverPublicKeyB64, 'base64')]),
    format: 'der',
    type: 'spki'
  })
  const shared = diffieHellman({ privateKey, publicKey: serverKey })
  const proof = createHmac('sha256', shared)
    .update(`blackfish-relay-host-proof/v1\n${challenge.nonce}\n${host.relayHostId}`)
    .digest('base64url')
  return { nonce: challenge.nonce, proof }
}

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const RELAY_TOKEN = '/v1/desktop/auth/relay-token'

/** The whole exchange a host that holds its key makes. */
async function relayTokenWithProof(host: Host, accessToken: string): Promise<Response> {
  const challenge = await challengeFor(host, accessToken)
  return postJson(worker, RELAY_TOKEN, { ...shown(host), hostProof: answer(host, challenge) }, accessToken)
}

const keys = () => createRemoteJWKSet(new URL(`${worker.url}/.well-known/jwks.json`))

describe('relay tokens', () => {
  it('names the account, profile and relay host, for audience orca-relay', async () => {
    const session = await signInAs(worker, OWNER)
    const host = hostKey()
    const response = await relayTokenWithProof(host, session.accessToken)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { relayToken: string; expiresAt: number }
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'relayToken'])
    const { payload, protectedHeader } = await jwtVerify(body.relayToken, keys(), { issuer: worker.url, audience: 'orca-relay' })
    expect(protectedHeader.alg).toBe('ES256')
    expect(payload).toMatchObject({
      sub: session.cloud.userId,
      prof: session.cloud.cloudProfileId,
      relayHostId: host.relayHostId,
      purpose: 'host-control',
      github_id: '9001'
    })
    expect(body.expiresAt).toBe((payload.exp ?? 0) * 1000)
  })

  it('refuses a host id that is not the key it came with', async () => {
    const session = await signInAs(worker, OWNER)
    const response = await postJson(
      worker,
      '/v1/desktop/auth/relay-token',
      { relayHostId: hostKey().relayHostId, hostPublicKeyB64: hostKey().hostPublicKeyB64 },
      session.accessToken
    )
    expect(response.status).toBe(400)
  })

  it('another account cannot get a token for a host that is already someone else’s', async () => {
    const host = hostKey()
    const owner = await signInAs(worker, OWNER)
    expect((await relayTokenWithProof(host, owner.accessToken)).status).toBe(200)
    const other = await signInAs(worker, OTHER)
    const refused = await relayTokenWithProof(host, other.accessToken)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'host_owned_elsewhere' })
  })

  // BAD-1925: a relay token needs a proof over a fresh nonce made with the host's private key.
  describe('proof of the host key', () => {
    // One sign-in each, kept under the Worker's per-IP sign-in limit.
    let owner: SessionAnswer
    let other: SessionAnswer
    beforeAll(async () => {
      owner = await signInAs(worker, OWNER)
      other = await signInAs(worker, OTHER)
    })

    it('answers a request without proof with a challenge, and claims nothing', async () => {
      const host = hostKey()
      const challenge = await challengeFor(host, other.accessToken)
      expect(challenge.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(Buffer.from(challenge.serverPublicKeyB64, 'base64')).toHaveLength(32)
      expect(challenge.expiresAt).toBeGreaterThan(Date.now())
      expect((await relayTokenWithProof(host, owner.accessToken)).status).toBe(200)
    })

    it('a second account with only the public key cannot claim the host, and the owner still gets its token', async () => {
      const host = hostKey()
      const guessed = { ...shown(host), hostProof: answer(host, await challengeFor(host, other.accessToken), hostKey().privateKey) }
      const refused = await postJson(worker, RELAY_TOKEN, guessed, other.accessToken)
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({ error: 'host_proof_invalid' })
      const made = { ...shown(host), hostProof: { nonce: (await challengeFor(host, other.accessToken)).nonce, proof: 'A'.repeat(43) } }
      expect((await postJson(worker, RELAY_TOKEN, made, other.accessToken)).status).toBe(403)
      const first = await relayTokenWithProof(host, owner.accessToken)
      expect(first.status).toBe(200)
      const { relayToken } = (await first.json()) as { relayToken: string }
      const { payload } = await jwtVerify(relayToken, keys(), { issuer: worker.url, audience: 'orca-relay' })
      expect(payload).toMatchObject({ sub: owner.cloud.userId, relayHostId: host.relayHostId })
    })

    it('spends a challenge on its first answer, and binds it to the account and host that asked', async () => {
      const host = hostKey()
      const challenge = await challengeFor(host, owner.accessToken)
      const body = { ...shown(host), hostProof: answer(host, challenge) }
      expect((await postJson(worker, RELAY_TOKEN, body, owner.accessToken)).status).toBe(200)
      expect((await postJson(worker, RELAY_TOKEN, body, owner.accessToken)).status).toBe(403)

      // The owner's proof, sent by another account, is refused (and spends the challenge).
      const stolen = { ...shown(host), hostProof: answer(host, await challengeFor(host, owner.accessToken)) }
      expect((await postJson(worker, RELAY_TOKEN, stolen, other.accessToken)).status).toBe(403)
      expect((await postJson(worker, RELAY_TOKEN, stolen, owner.accessToken)).status).toBe(403)

      // A challenge given for one host does not answer for another, even one the caller holds.
      const second = hostKey()
      const forFirst = await challengeFor(host, owner.accessToken)
      const crossed = { ...shown(second), hostProof: answer(second, forFirst) }
      expect((await postJson(worker, RELAY_TOKEN, crossed, owner.accessToken)).status).toBe(403)
    })

    it('refuses a malformed proof', async () => {
      const body = { ...shown(hostKey()), hostProof: { nonce: 'short', proof: 'short' } }
      expect((await postJson(worker, RELAY_TOKEN, body, owner.accessToken)).status).toBe(400)
    })
  })

  it('needs a valid access token', async () => {
    expect((await postJson(worker, RELAY_TOKEN, shown(hostKey()), 'nope')).status).toBe(401)
  })
})

const CONNECTOR_TOKEN = '/v1/desktop/auth/connector-token'

type InstallKey = { privateKey: KeyObject; publicKey: string }

/** An install's connector host key, as the desktop makes it (connector-host-key.ts). */
function installKey(): InstallKey {
  const { privateKey } = generateKeyPairSync('ed25519')
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  return { privateKey, publicKey: jwk.x as string }
}

/** The proof the desktop signs (signConnectorHostProof): context, account, machine, key, time, nonce, kind. */
function proofFor(key: InstallKey, userId: string, machineId: string, options: { signedAt?: number; reset?: boolean; signWith?: KeyObject } = {}) {
  const signedAt = options.signedAt ?? Date.now()
  const nonce = randomBytes(16).toString('base64url')
  const message = ['orca-connector-host-proof/v1', userId, machineId, key.publicKey, String(signedAt), nonce, options.reset ? 'reset' : 'mint'].join('\n')
  const signature = sign(null, Buffer.from(message), options.signWith ?? key.privateKey).toString('base64url')
  return { publicKey: key.publicKey, signedAt, nonce, signature, ...(options.reset ? { reset: true } : {}) }
}

/** A connector-token request signed with the install's key, as a desktop that holds it makes it. */
function mintWith(session: SessionAnswer, machineId: string, key: InstallKey, options: Parameters<typeof proofFor>[3] = {}): Promise<Response> {
  return postJson(worker, CONNECTOR_TOKEN, { machineId, hostKey: proofFor(key, session.cloud.userId, machineId, options) }, session.accessToken)
}

async function refusal(response: Response): Promise<{ status: number; error: string }> {
  return { status: response.status, error: ((await response.json()) as { error: string }).error }
}

describe('connector tokens', () => {
  it('names the install for audience orca-connector, with a wake token beside it', async () => {
    const session = await signInAs(worker, OWNER)
    const machineId = 'install-0123456789abcdef'
    const response = await mintWith(session, machineId, installKey())
    expect(response.status).toBe(200)
    const body = (await response.json()) as { connectorToken: string; expiresAt: number; wakeToken: { token: string } }
    const connector = await jwtVerify(body.connectorToken, keys(), { issuer: worker.url, audience: 'orca-connector' })
    expect(connector.payload).toMatchObject({ sub: session.cloud.userId, mid: machineId, purpose: 'connector', github_id: '9001' })
    const wake = await jwtVerify(body.wakeToken.token, keys(), { issuer: worker.url, audience: 'orca-connector-wake' })
    expect(wake.payload).toMatchObject({ sub: session.cloud.userId, mid: machineId, purpose: 'connector-wake' })
  })

  // BAD-1896: the connector resolves a bot share sent to an email to the account that verified it.
  it('carries the email GitHub verified, and none for an account without one', async () => {
    const session = await signInAs(worker, OWNER)
    const mint = async (who: SessionAnswer, machineId: string) => {
      const response = await mintWith(who, machineId, installKey())
      expect(response.status).toBe(200)
      const body = (await response.json()) as { connectorToken: string }
      return (await jwtVerify(body.connectorToken, keys(), { issuer: worker.url, audience: 'orca-connector' })).payload
    }
    // BAD-1987: and the GitHub login, lower case, which resolves a share sent to that login.
    expect(await mint(session, 'install-email-claim-0001')).toMatchObject({ email: 'host@example.com', email_verified: true, github_login: 'host-owner', github_id: '9001' })
    const quiet = await signInAs(worker, { id: OTHER.id, login: OTHER.login })
    const payload = await mint(quiet, 'install-email-claim-0002')
    expect(payload.email).toBeUndefined()
    expect(payload.email_verified).toBeUndefined()
    expect(payload).toMatchObject({ github_login: 'other-person', github_id: '9002' })
  })

  it('refuses a malformed install id and another account’s install', async () => {
    const owner = await signInAs(worker, OWNER)
    expect((await mintWith(owner, 'short', installKey())).status).toBe(400)
    const machineId = 'install-owned-by-first-account'
    expect((await mintWith(owner, machineId, installKey())).status).toBe(200)
    const other = await signInAs(worker, OTHER)
    expect(await refusal(await mintWith(other, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
  })

  // BAD-1961: an install is claimed only by a caller that signs with its connector host key.
  describe('proof of the install key', () => {
    let owner: SessionAnswer
    let other: SessionAnswer
    beforeAll(async () => {
      owner = await signInAs(worker, OWNER)
      other = await signInAs(worker, OTHER)
    })
    const ownerOf = async (machineId: string) =>
      (await worker.db.prepare("SELECT account_id, public_key FROM hosts WHERE kind = 'machine' AND host_id = ?").bind(machineId).first()) as {
        account_id: string
        public_key: string | null
      } | null

    it('refuses a machine id without proof, and claims nothing', async () => {
      const machineId = 'install-no-proof-000001'
      const bare = await postJson(worker, CONNECTOR_TOKEN, { machineId }, other.accessToken)
      expect(await refusal(bare)).toEqual({ status: 403, error: 'host_proof_required' })
      expect(await ownerOf(machineId)).toBeNull()
      // The machine's own owner then gets its token.
      const key = installKey()
      expect((await mintWith(owner, machineId, key)).status).toBe(200)
      expect(await ownerOf(machineId)).toEqual({ account_id: owner.cloud.userId, public_key: key.publicKey })
    })

    it('a second account cannot claim the owner’s machine id, with or without a key of its own', async () => {
      const machineId = 'install-squat-target-01'
      const key = installKey()
      expect((await mintWith(owner, machineId, key)).status).toBe(200)
      // Its own key, its own valid signature: still another account's install.
      expect(await refusal(await mintWith(other, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
      // The owner's public key, signed with another key: not a proof.
      const forged = await mintWith(other, machineId, key, { signWith: installKey().privateKey })
      expect(await refusal(forged)).toEqual({ status: 403, error: 'host_proof_invalid' })
      // The owner's own proof, sent by the other account: signed for the owner's account, so invalid.
      const stolen = proofFor(key, owner.cloud.userId, machineId)
      expect(await refusal(await postJson(worker, CONNECTOR_TOKEN, { machineId, hostKey: stolen }, other.accessToken))).toEqual({
        status: 403,
        error: 'host_proof_invalid'
      })
      expect(await ownerOf(machineId)).toEqual({ account_id: owner.cloud.userId, public_key: key.publicKey })
      // And the owner keeps getting tokens with no extra step.
      expect((await mintWith(owner, machineId, key)).status).toBe(200)
    })

    it('another account never takes an idle install that holds a different key', async () => {
      const machineId = 'install-idle-keyed-0001'
      const key = installKey()
      expect((await mintWith(owner, machineId, key)).status).toBe(200)
      await worker.db.prepare("UPDATE hosts SET last_seen_at = 0 WHERE kind = 'machine' AND host_id = ?").bind(machineId).run()
      expect(await refusal(await mintWith(other, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
      // The same install's key, signed in to another account after the idle time, may move it.
      expect((await mintWith(other, machineId, key)).status).toBe(200)
    })

    it('adopts the first proven key on an install claimed before proofs, and holds a claim from another account', async () => {
      const machineId = 'install-claimed-before-01'
      const now = Date.now()
      await worker.db
        .prepare("INSERT INTO hosts (kind, host_id, account_id, public_key, first_seen_at, last_seen_at) VALUES ('machine', ?, ?, NULL, ?, ?)")
        .bind(machineId, owner.cloud.userId, now, now)
        .run()
      expect(await refusal(await mintWith(other, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
      const key = installKey()
      expect((await mintWith(owner, machineId, key)).status).toBe(200)
      expect(await ownerOf(machineId)).toEqual({ account_id: owner.cloud.userId, public_key: key.publicKey })
    })

    it('spends each proof once, refuses an old one with the server time, and a bad signature', async () => {
      const machineId = 'install-replay-stale-01'
      const key = installKey()
      const body = { machineId, hostKey: proofFor(key, owner.cloud.userId, machineId) }
      expect((await postJson(worker, CONNECTOR_TOKEN, body, owner.accessToken)).status).toBe(200)
      expect(await refusal(await postJson(worker, CONNECTOR_TOKEN, body, owner.accessToken))).toEqual({ status: 403, error: 'host_proof_replayed' })
      const stale = await mintWith(owner, machineId, key, { signedAt: Date.now() - 10 * 60_000 })
      expect(stale.status).toBe(403)
      const staleBody = (await stale.json()) as { error: string; serverTime: number }
      expect(staleBody.error).toBe('host_proof_stale')
      expect(Math.abs(staleBody.serverTime - Date.now())).toBeLessThan(60_000)
      const malformed = { machineId, hostKey: { ...proofFor(key, owner.cloud.userId, machineId), signature: 'short' } }
      expect((await postJson(worker, CONNECTOR_TOKEN, malformed, owner.accessToken)).status).toBe(400)
    })

    it('replaces its own key only on a reset right after a fresh sign-in', async () => {
      const machineId = 'install-key-reset-00001'
      const first = installKey()
      const fresh = await signInAs(worker, OWNER)
      expect((await mintWith(fresh, machineId, first)).status).toBe(200)
      const second = installKey()
      expect(await refusal(await mintWith(fresh, machineId, second))).toEqual({ status: 403, error: 'host_key_mismatch' })
      // A sign-in from long ago may not reset.
      const old = await signInAs(worker, OWNER)
      await worker.db.prepare('UPDATE sessions SET created_at = 0 WHERE account_id = ? AND created_at = (SELECT MAX(created_at) FROM sessions WHERE account_id = ?)').bind(old.cloud.userId, old.cloud.userId).run()
      expect(await refusal(await mintWith(old, machineId, second, { reset: true }))).toEqual({ status: 403, error: 'recent_sign_in_required' })
      expect((await mintWith(fresh, machineId, second, { reset: true })).status).toBe(200)
      expect(await refusal(await mintWith(fresh, machineId, first))).toEqual({ status: 403, error: 'host_key_mismatch' })
      expect((await mintWith(fresh, machineId, second)).status).toBe(200)
    })

    it('a sign-in naming a machine claims nothing, and gets no wake token for another account’s install', async () => {
      const machineId = 'install-session-wake-001'
      expect((await mintWith(owner, machineId, installKey())).status).toBe(200)
      const refreshed = await postJson(worker, '/v1/desktop/auth/refresh', { refreshToken: other.refreshToken, machineId })
      expect(refreshed.status).toBe(200)
      const answer = (await refreshed.json()) as { refreshToken: string; wakeToken?: unknown }
      other = { ...other, refreshToken: answer.refreshToken }
      expect(answer.wakeToken).toBeUndefined()
      // A fresh install's id named in a refresh is not claimed by it.
      const unclaimed = 'install-session-wake-002'
      const again = await postJson(worker, '/v1/desktop/auth/refresh', { refreshToken: other.refreshToken, machineId: unclaimed })
      expect(again.status).toBe(200)
      other = { ...other, refreshToken: ((await again.json()) as { refreshToken: string }).refreshToken }
      expect(await ownerOf(unclaimed)).toBeNull()
    })
  })
})

// BAD-2003: since BAD-1957 an invited person signs in too. Their account must not keep an owner's
// install by claiming its machine id first: an owner's proven claim takes it back at once, and an
// owner may release any install's claim so its own install claims it again.
describe('an invited account and an owner’s install', () => {
  const INVITED = { id: 9301, login: 'invited-pat', email: 'pat@example.com' }
  const THIRD = { id: 9302, login: 'invited-sam', email: 'sam@example.com' }
  let owner: SessionAnswer
  let invited: SessionAnswer
  let third: SessionAnswer
  beforeAll(async () => {
    owner = await signInAs(worker, OWNER)
    for (const person of [INVITED, THIRD]) {
      expect((await postJson(worker, '/v1/invites', { invitee: person.login }, owner.accessToken)).status).toBe(201)
    }
    invited = await signInAs(worker, INVITED)
    third = await signInAs(worker, THIRD)
  })
  const holder = async (machineId: string) =>
    (await worker.db.prepare("SELECT account_id, public_key FROM hosts WHERE kind = 'machine' AND host_id = ?").bind(machineId).first()) as {
      account_id: string
      public_key: string | null
    } | null
  const release = (session: SessionAnswer, machineId: string) => postJson(worker, '/v1/machines/release', { machineId }, session.accessToken)

  it('an owner’s install takes its machine id back from an invited account that claimed it first', async () => {
    const machineId = 'install-squatted-first-01'
    const squatter = installKey()
    expect((await mintWith(invited, machineId, squatter)).status).toBe(200)
    const real = installKey()
    expect((await mintWith(owner, machineId, real)).status).toBe(200)
    expect(await holder(machineId)).toEqual({ account_id: owner.cloud.userId, public_key: real.publicKey })
    // And the invited account cannot take it again, with its old key or a new one.
    expect(await refusal(await mintWith(invited, machineId, squatter))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
    expect(await refusal(await mintWith(invited, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
  })

  // BAD-2048: the owner's sign-in names its new install, which no other account may claim from then on.
  it('an owner’s sign-in binds its new install id: an invited account’s claim is refused, the install adopts its key', async () => {
    const machineId = 'install-owner-signin-001'
    const ownerAgain = await signInAs(worker, OWNER, machineId)
    expect(await holder(machineId)).toEqual({ account_id: ownerAgain.cloud.userId, public_key: null })
    expect(await refusal(await mintWith(invited, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
    const real = installKey()
    expect((await mintWith(ownerAgain, machineId, real)).status).toBe(200)
    expect(await holder(machineId)).toEqual({ account_id: owner.cloud.userId, public_key: real.publicKey })
  })

  it('an invited account’s sign-in binds nothing, and an owner’s sign-in never moves a claimed install', async () => {
    const fresh = 'install-invited-signin-01'
    const invitedAgain = await signInAs(worker, INVITED, fresh)
    expect(await holder(fresh)).toBeNull()
    const key = installKey()
    expect((await mintWith(invitedAgain, fresh, key)).status).toBe(200)
    await signInAs(worker, OWNER, fresh)
    expect(await holder(fresh)).toEqual({ account_id: invited.cloud.userId, public_key: key.publicKey })
  })

  it('an invited account keeps its own install against another invited account', async () => {
    const machineId = 'install-invited-own-0001'
    const key = installKey()
    expect((await mintWith(invited, machineId, key)).status).toBe(200)
    expect(await refusal(await mintWith(third, machineId, installKey()))).toEqual({ status: 403, error: 'host_owned_elsewhere' })
    expect(await holder(machineId)).toEqual({ account_id: invited.cloud.userId, public_key: key.publicKey })
  })

  it('an owner releases a wrong claim, and the install claims its id again; nobody else may release', async () => {
    const machineId = 'install-wrong-claim-0001'
    expect((await mintWith(third, machineId, installKey())).status).toBe(200)
    expect(await refusal(await release(invited, machineId))).toEqual({ status: 403, error: 'not_an_owner' })
    expect(await refusal(await release(third, machineId))).toEqual({ status: 403, error: 'not_an_owner' })
    expect((await holder(machineId))?.account_id).toBe(third.cloud.userId)
    const released = await release(owner, machineId)
    expect(released.status).toBe(200)
    expect(await released.json()).toEqual({ released: true })
    expect(await holder(machineId)).toBeNull()
    const key = installKey()
    expect((await mintWith(invited, machineId, key)).status).toBe(200)
    expect(await holder(machineId)).toEqual({ account_id: invited.cloud.userId, public_key: key.publicKey })
    expect(await (await release(owner, 'install-never-claimed-01')).json()).toEqual({ released: false })
    expect((await release(owner, 'short')).status).toBe(400)
  })
})
