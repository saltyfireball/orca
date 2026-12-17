// BAD-1918. Rate limits on every route but /health, through Cloudflare rate-limit bindings (the list
// and why each is set as it is: scripts/rate-limits.mjs). Per IP before anything else is read, per
// host once its credential checks, per cloud-hosted webhook once its key checks. A Worker without
// the bindings is not limited.
import type { Env } from './env'
import { json } from './http'

export const RATE_LIMIT_WINDOW_SECONDS = 60

export type RouteGroup = 'v1' | 'ingress' | 'hooks' | 'connect' | 'admin'

async function allowed(binding: RateLimit | undefined, key: string): Promise<boolean> {
  if (!binding) {
    return true
  }
  const { success } = await binding.limit({ key })
  return success
}

const tooMany = () => json({ error: 'rate_limited' }, 429, { 'retry-after': String(RATE_LIMIT_WINDOW_SECONDS) })

/** The 429 for a caller's address over its route group's limit, or null to go on. */
export async function ipLimitAnswer(env: Env, request: Request, group: RouteGroup): Promise<Response | null> {
  // Cloudflare sets this on every request and overwrites what a client sends.
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  const binding = group === 'connect' ? env.CONNECT_IP_LIMIT : env.IP_LIMIT
  return (await allowed(binding, `${group}:${ip}`)) ? null : tooMany()
}

/** The 429 for a host over its limit, or null. */
export async function hostLimitAnswer(env: Env, hostId: string): Promise<Response | null> {
  return (await allowed(env.HOST_LIMIT, `host:${hostId}`)) ? null : tooMany()
}

/** The 429 for a cloud-hosted webhook over its limit, or null. */
export async function hookLimitAnswer(env: Env, hookId: string): Promise<Response | null> {
  return (await allowed(env.HOOK_LIMIT, `hook:${hookId}`)) ? null : tooMany()
}
