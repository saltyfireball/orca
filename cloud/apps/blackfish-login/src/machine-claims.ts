// BAD-2003: since BAD-1957 an invited person signs in too, so the first proven claim of a machine id
// (store.ts claimMachine) is no longer an owner's by default. An account that learns an owner's
// install id and claims it first with a key of its own would keep it for good (an idle install moves
// only with the same key). Two rules close that: an owner's proven claim takes an install held by an
// account that is not an owner (ownerTakesMachine, from connectorToken), and an owner may release any
// install's claim (POST /v1/machines/release) so the right install claims its id again. Owners are the
// accounts the allow-list names (github.ts isOwner); a claim one of them holds is never taken.
import { z } from 'zod'
import { authenticate, type Ctx } from './context'
import { MACHINE_ID } from './desktop-auth'
import type { Env } from './env'
import { isOwner } from './github'
import { fail, json, readJsonBody } from './http'
import type { Account } from './store'

export function accountIsOwner(env: Env, account: Pick<Account, 'github_id' | 'github_login'>): boolean {
  return isOwner(env, { id: account.github_id, login: account.github_login })
}

/**
 * An owner's proven claim of an install another account holds: takes it when that account is not an owner. One
 * statement, conditioned on the holder read, so a claim that changed in between is left alone.
 */
export async function ownerTakesMachine(
  env: Env,
  caller: Pick<Account, 'id' | 'github_id' | 'github_login'>,
  input: { machineId: string; publicKey: string },
  now: number
): Promise<boolean> {
  if (!accountIsOwner(env, caller)) {
    return false
  }
  const holder = await env.DB.prepare(
    `SELECT hosts.account_id, accounts.github_id, accounts.github_login FROM hosts
     LEFT JOIN accounts ON accounts.id = hosts.account_id WHERE hosts.kind = 'machine' AND hosts.host_id = ?`
  )
    .bind(input.machineId)
    .first<{ account_id: string; github_id: number | null; github_login: string | null }>()
  if (!holder || holder.account_id === caller.id) {
    return false
  }
  if (holder.github_id !== null && holder.github_login !== null && accountIsOwner(env, { github_id: holder.github_id, github_login: holder.github_login })) {
    return false
  }
  const taken = await env.DB.prepare(
    `UPDATE hosts SET account_id = ?1, public_key = ?2, first_seen_at = ?3, last_seen_at = ?3
     WHERE kind = 'machine' AND host_id = ?4 AND account_id = ?5`
  )
    .bind(caller.id, input.publicKey, now, input.machineId, holder.account_id)
    .run()
  return taken.meta.changes > 0
}

const ReleaseBody = z.object({ machineId: z.string().regex(MACHINE_ID) }).strict()

/** POST /v1/machines/release: an owner drops an install's claim; the next proven claim takes it. */
export async function releaseMachine(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  if (!accountIsOwner(ctx.env, caller.account)) {
    return fail(403, 'not_an_owner')
  }
  const parsed = ReleaseBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const dropped = await ctx.env.DB.prepare("DELETE FROM hosts WHERE kind = 'machine' AND host_id = ?")
    .bind(parsed.data.machineId)
    .run()
  return json({ released: dropped.meta.changes > 0 })
}
