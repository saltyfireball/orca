// The relay and connector tokens the desktop asks for with its access token (relay-http-client.ts
// exchangeRelayAuthorization, connector-token-mint.ts). A host belongs to the first account that
// uses it (store.ts claimHost, claimMachine), so one account never gets tokens for another's host. A
// relay host is claimed only by a caller that proves it holds the host's private key (BAD-1925,
// relay-host-proof.ts), and an install only by one that signs with its connector host key (BAD-1961,
// connector-host-proof.ts).
import { z } from 'zod'
import { authenticate, type Ctx } from './context'
import { relayHostIdFor } from './crypto'
import { MACHINE_ID } from './desktop-auth'
import { fail, json, readJsonBody } from './http'
import { ConnectorHostProofSchema, connectorProofHolds, RECENT_SIGN_IN_MS } from './connector-host-proof'
import { hostProofHolds, issueHostChallenge } from './relay-host-proof'
import { ownerTakesMachine } from './machine-claims'
import { claimHost, claimMachine } from './store'
import { mintConnectorToken, mintRelayToken, mintWakeToken } from './tokens'

const RelayBody = z.object({
  relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  hostPublicKeyB64: z.string().min(1).max(128),
  // BAD-1925: the answer to the challenge a request without it is given (428 host_proof_required).
  hostProof: z
    .object({
      nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
    })
    .strict()
    .optional()
})

export async function relayToken(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  const parsed = RelayBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const { relayHostId, hostPublicKeyB64, hostProof } = parsed.data
  // The host id is the key's hash, so a token only ever names the key the host showed.
  if ((await relayHostIdFor(hostPublicKeyB64)) !== relayHostId) {
    return fail(400, 'host_key_mismatch')
  }
  // Knowing the public key is not enough: the caller answers a fresh challenge with the private key.
  if (!hostProof) {
    const challenge = await issueHostChallenge(ctx.env.DB, caller.account.id, relayHostId, ctx.now)
    return fail(428, 'host_proof_required', { challenge })
  }
  const proven = await hostProofHolds(
    ctx.env.DB,
    { accountId: caller.account.id, relayHostId, hostPublicKeyB64, nonce: hostProof.nonce, proof: hostProof.proof },
    ctx.now
  )
  if (!proven) {
    return fail(403, 'host_proof_invalid')
  }
  if (!(await claimHost(ctx.env.DB, 'relay', relayHostId, caller.account.id, hostPublicKeyB64, ctx.now))) {
    return fail(403, 'host_owned_elsewhere')
  }
  const subject = { accountId: caller.account.id, profileId: caller.profile.id, githubId: caller.account.github_id }
  const minted = await mintRelayToken(ctx.env, ctx.issuer, subject, relayHostId, ctx.now)
  // The desktop reads this shape strictly: these two keys and nothing else.
  return json({ relayToken: minted.token, expiresAt: minted.expiresAt })
}

const ConnectorBody = z.object({
  machineId: z.string().regex(MACHINE_ID),
  // BAD-1961: the install's signed proof (connector-host-proof.ts); sent because the capabilities
  // advertise connector.hostKey, or on the 403 host_proof_required a request without it gets.
  hostKey: ConnectorHostProofSchema.optional()
})

export async function connectorToken(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  const parsed = ConnectorBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const { machineId, hostKey } = parsed.data
  // Knowing the machine id is not enough: the caller signs with the install's own key.
  if (!hostKey) {
    return fail(403, 'host_proof_required')
  }
  const verdict = await connectorProofHolds(ctx.env.DB, { accountId: caller.account.id, machineId, proof: hostKey }, ctx.now)
  if (verdict !== 'ok') {
    // The desktop corrects its clock from serverTime and signs again.
    return fail(403, verdict, verdict === 'host_proof_stale' ? { serverTime: ctx.now } : {})
  }
  const signedInAt = caller.session.created_at ?? 0
  if (hostKey.reset && ctx.now - signedInAt > RECENT_SIGN_IN_MS) {
    return fail(403, 'recent_sign_in_required')
  }
  const claim = await claimMachine(ctx.env.DB, machineId, caller.account.id, hostKey.publicKey, hostKey.reset === true, ctx.now)
  if (claim === 'key_mismatch') {
    // Signed in again, the desktop asks to replace its key (reset) and is let through above.
    return fail(403, 'host_key_mismatch')
  }
  // BAD-2003: an invited account that claimed an owner's install id first does not keep it.
  if (
    claim === 'owned_elsewhere' &&
    !(await ownerTakesMachine(ctx.env, caller.account, { machineId, publicKey: hostKey.publicKey }, ctx.now))
  ) {
    return fail(403, 'host_owned_elsewhere')
  }
  const subject = { accountId: caller.account.id, profileId: caller.profile.id, githubId: caller.account.github_id }
  const [connector, wake] = await Promise.all([
    mintConnectorToken(ctx.env, ctx.issuer, subject, machineId, ctx.now, caller.account.email, caller.account.github_login),
    mintWakeToken(ctx.env, ctx.issuer, subject, machineId, ctx.now)
  ])
  return json({
    connectorToken: connector.token,
    expiresAt: connector.expiresAt,
    wakeToken: { token: wake.token, expiresAt: wake.expiresAt }
  })
}
