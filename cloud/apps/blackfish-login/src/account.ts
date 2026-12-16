// Account deletion (account-deletion-client.ts): the preview, then the delete itself, which needs
// the account's email typed back and the sign-in's refresh token.
import { z } from 'zod'
import { authenticate, type Ctx } from './context'
import { fail, json, readJsonBody } from './http'
import { deleteAccount, sessionForRefreshToken } from './store'

export async function deletionPreview(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  // No teams yet, so nothing ever blocks a self-serve delete.
  return json({ email: caller.account.email, blocked: false, blockerReason: null, teams: [] })
}

const DeleteBody = z.object({ email: z.string().max(320), refreshToken: z.string().min(1).max(256) })

export async function deletionStart(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  const parsed = DeleteBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const proof = await sessionForRefreshToken(ctx.env.DB, parsed.data.refreshToken, ctx.now)
  if (proof?.id !== caller.session.id) {
    return fail(403, 'recent_sign_in_required')
  }
  if (parsed.data.email.trim().toLowerCase() !== caller.account.email.toLowerCase()) {
    return fail(400, 'email_mismatch')
  }
  await deleteAccount(ctx.env.DB, caller.account.id)
  return json({ status: 'deleting' })
}
