import { issuerFor, type Env } from './env'
import { fail, readBearer } from './http'
import { limitAccount } from './rate-limit'
import { getAccount, getLiveSession, getProfile, type Account, type Profile, type Session } from './store'
import { verifyAccessToken } from './tokens'

export type Ctx = { env: Env; request: Request; issuer: string; now: number }

export function context(env: Env, request: Request): Ctx {
  return { env, request, issuer: issuerFor(env, request), now: Date.now() }
}

export type Caller = { account: Account; profile: Profile; session: Session }

/** The signed-in caller behind the Bearer access token, or the 401 to answer with. */
export async function authenticate(ctx: Ctx): Promise<Caller | Response> {
  const token = readBearer(ctx.request)
  const claims = token ? await verifyAccessToken(ctx.env, ctx.issuer, token) : null
  // A revoked session ends its access tokens at once, not when they expire.
  const session = claims ? await getLiveSession(ctx.env.DB, claims.sessionId) : null
  if (!claims || !session || session.account_id !== claims.accountId || session.profile_id !== claims.profileId) {
    return fail(401, 'invalid_token')
  }
  await limitAccount(ctx.env, claims.accountId)
  const [account, profile] = await Promise.all([
    getAccount(ctx.env.DB, claims.accountId),
    getProfile(ctx.env.DB, claims.profileId)
  ])
  if (!account || !profile) {
    return fail(401, 'invalid_token')
  }
  return { account, profile, session }
}
