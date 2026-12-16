// Rate limits (BAD-1895, docs/blackfish-cloud.md "Rate limits"): per IP on every sign-in and token
// route, per account wherever the account is known. Cloudflare rate-limit bindings; the limits
// themselves are in scripts/rate-limits.mjs. A Worker without the bindings is not limited.
import type { Env } from './env'
import { fail, HttpError } from './http'
import { page } from './pages'

/** How the bindings are counted; an answer says when to try again. */
export const RATE_LIMIT_WINDOW_SECONDS = 60

/** A browser leg a person walks, or an API call a desktop or host makes. */
export type IpGroup = 'sign-in' | 'token'

function limiter(env: Env, group: IpGroup): RateLimit | undefined {
  return group === 'sign-in' ? env.SIGN_IN_IP_LIMIT : env.TOKEN_IP_LIMIT
}

async function allowed(binding: RateLimit | undefined, key: string): Promise<boolean> {
  if (!binding) {
    return true
  }
  const { success } = await binding.limit({ key })
  return success
}

const RETRY_AFTER = { 'retry-after': String(RATE_LIMIT_WINDOW_SECONDS) }

/** The 429 for a caller over the per-IP limit of `group`, or null to go on. */
export async function ipLimitAnswer(env: Env, request: Request, group: IpGroup): Promise<Response | null> {
  // Cloudflare sets this on every request and overwrites what a client sends.
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  if (await allowed(limiter(env, group), `${group}:${ip}`)) {
    return null
  }
  if (group === 'sign-in') {
    const answer = page(
      'Too many sign-ins',
      '<p>Too many sign-in attempts from this network. Wait a minute, then start again from Blackfish.</p>',
      429
    )
    answer.headers.set('retry-after', RETRY_AFTER['retry-after'])
    return answer
  }
  return fail(429, 'rate_limited', {}, RETRY_AFTER)
}

/** Counts one call for `accountId`; false when it is over its limit. */
export function accountWithinLimit(env: Env, accountId: string): Promise<boolean> {
  return allowed(env.ACCOUNT_LIMIT, `account:${accountId}`)
}

/** Throws the 429 when `accountId` is over its limit. */
export async function limitAccount(env: Env, accountId: string): Promise<void> {
  if (!(await accountWithinLimit(env, accountId))) {
    throw new HttpError(429, 'rate_limited', RETRY_AFTER)
  }
}
