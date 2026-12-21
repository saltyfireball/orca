// login.<domain>: Blackfish Cloud accounts and tokens (docs/blackfish-cloud.md, BAD-1888).
import { deletionPreview, deletionStart } from './account'
import { context, type Ctx } from './context'
import {
  authorize,
  capabilitiesRoute,
  clientProbe,
  logout,
  orgRoute,
  profileRoute,
  refresh,
  session
} from './desktop-auth'
import type { Env } from './env'
import { githubCallback } from './github-callback'
import { connectorToken, relayToken } from './host-tokens'
import { fail, HttpError, json } from './http'
import { createInvite, listInvites, revokeInvites } from './invites'
import { releaseMachine } from './machine-claims'
import { page } from './pages'
import { ipLimitAnswer, type IpGroup } from './rate-limit'
import { closeRequest, codePage, decide, donePage, pollRequest, startBrowser, startRequest, verificationPage } from './server-sign-in'
import { jwks } from './tokens'

type Handler = (ctx: Ctx) => Promise<Response> | Response
type Route = { handler: Handler; limit?: IpGroup }

// Every sign-in and token route is limited per IP (src/rate-limit.ts): a browser leg a person walks,
// or an API call a desktop or host makes. Only the public, cacheable pages are not.
const browser = (handler: Handler): Route => ({ handler, limit: 'sign-in' })
const api = (handler: Handler): Route => ({ handler, limit: 'token' })
const open = (handler: Handler): Route => ({ handler })

const ROUTES: Record<string, Route> = {
  'GET /v1/desktop/auth/authorize': browser(authorize),
  'GET /v1/github/callback': browser(githubCallback),
  'POST /v1/desktop/auth/session': api(session),
  'POST /v1/desktop/auth/refresh': api(refresh),
  'POST /v1/desktop/auth/capabilities': api(capabilitiesRoute),
  'POST /v1/desktop/auth/profile': api(profileRoute),
  'POST /v1/desktop/auth/org': api(orgRoute),
  'POST /v1/desktop/auth/logout': api(logout),
  'POST /v1/desktop/auth/relay-token': api(relayToken),
  'POST /v1/desktop/auth/connector-token': api(connectorToken),
  'GET /v1/desktop/account/deletion': api(deletionPreview),
  'POST /v1/desktop/account/deletion': api(deletionStart),
  // BAD-1957: an owner's invites (signed in, an account the allow-list names).
  'POST /v1/invites': api(createInvite),
  'GET /v1/invites': api(listInvites),
  'POST /v1/invites/revoke': api(revokeInvites),
  // BAD-2003: an owner drops a wrong claim of an install id.
  'POST /v1/machines/release': api(releaseMachine),
  'POST /v1/server-sign-in/requests': api(startRequest),
  'POST /v1/server-sign-in/requests/poll': api(pollRequest),
  'POST /v1/server-sign-in/requests/close': api(closeRequest),
  'GET /server-sign-in': browser(verificationPage),
  'GET /server-sign-in/start': browser(startBrowser),
  'POST /server-sign-in/decide': browser(decide),
  'GET /server-sign-in/done': open(() => donePage()),
  'GET /v1/desktop/auth/server-sign-in/code': browser((ctx) => codePage(ctx)),
  'GET /.well-known/jwks.json': open(async (ctx) => json(await jwks(ctx.env), 200, { 'cache-control': 'public, max-age=300' })),
  'GET /.well-known/openid-configuration': open((ctx) => json(discovery(ctx.issuer), 200, { 'cache-control': 'public, max-age=300' })),
  'GET /health': open(() => json({ ok: true })),
  'GET /': open(() => page('Blackfish Cloud', '<p>Sign-in for Blackfish. Nothing to see here; sign in from the app.</p>'))
}

function discovery(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/v1/desktop/auth/authorize`,
    token_endpoint: `${issuer}/v1/desktop/auth/session`,
    jwks_uri: `${issuer}/.well-known/jwks.json`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['ES256'],
    scopes_supported: ['openid', 'profile', 'email', 'offline_access']
  }
}

const CLIENT_PROBE = /^\/v1\/desktop\/auth\/clients\/([^/]{1,128})$/

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const ctx = context(env, request)
    const { pathname } = new URL(request.url)
    try {
      const probe = request.method === 'GET' ? CLIENT_PROBE.exec(pathname) : null
      if (probe) {
        return (await ipLimitAnswer(env, request, 'token')) ?? clientProbe(ctx, decodeURIComponent(probe[1]!))
      }
      const route = `${request.method} ${pathname}`
      const found = ROUTES[route]
      if (!found) {
        return fail(404, 'not_found')
      }
      return (found.limit && (await ipLimitAnswer(env, request, found.limit))) || (await found.handler(ctx))
    } catch (error) {
      if (error instanceof HttpError) {
        return fail(error.status, error.code, {}, error.headers)
      }
      // Never the error itself: it can carry request details.
      console.error('blackfish-login: unhandled', error instanceof Error ? error.name : 'unknown')
      return fail(500, 'server_error')
    }
  }
} satisfies ExportedHandler<Env>
