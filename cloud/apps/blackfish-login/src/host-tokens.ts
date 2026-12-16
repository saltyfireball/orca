// The relay and connector tokens the desktop asks for with its access token (relay-http-client.ts
// exchangeRelayAuthorization, connector-token-mint.ts). A host belongs to the first account that
// uses it (store.ts claimHost), so one account never gets tokens for another's host.
import { z } from 'zod'
import { authenticate, type Ctx } from './context'
import { relayHostIdFor } from './crypto'
import { MACHINE_ID } from './desktop-auth'
import { fail, json, readJsonBody } from './http'
import { claimHost } from './store'
import { mintConnectorToken, mintRelayToken, mintWakeToken } from './tokens'

const RelayBody = z.object({
  relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  hostPublicKeyB64: z.string().min(1).max(128)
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
  const { relayHostId, hostPublicKeyB64 } = parsed.data
  // The host id is the key's hash, so a token only ever names the key the host showed.
  if ((await relayHostIdFor(hostPublicKeyB64)) !== relayHostId) {
    return fail(400, 'host_key_mismatch')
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
  // Only sent to a server that advertises connector.hostKey, which this one does not yet.
  hostKey: z.unknown().optional()
})

export async function connectorToken(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  const parsed = ConnectorBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success || parsed.data.hostKey !== undefined) {
    return fail(400, 'invalid_request')
  }
  const { machineId } = parsed.data
  if (!(await claimHost(ctx.env.DB, 'machine', machineId, caller.account.id, null, ctx.now))) {
    return fail(403, 'host_owned_elsewhere')
  }
  const subject = { accountId: caller.account.id, profileId: caller.profile.id, githubId: caller.account.github_id }
  const [connector, wake] = await Promise.all([
    mintConnectorToken(ctx.env, ctx.issuer, subject, machineId, ctx.now, caller.account.email),
    mintWakeToken(ctx.env, ctx.issuer, subject, machineId, ctx.now)
  ])
  return json({
    connectorToken: connector.token,
    expiresAt: connector.expiresAt,
    wakeToken: { token: wake.token, expiresAt: wake.expiresAt }
  })
}
