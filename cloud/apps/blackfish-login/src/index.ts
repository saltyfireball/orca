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
import { page } from './pages'
import { closeRequest, codePage, decide, donePage, pollRequest, startBrowser, startRequest, verificationPage } from './server-sign-in'
import { jwks } from './tokens'

type Handler = (ctx: Ctx) => Promise<Response> | Response

const ROUTES: Record<string, Handler> = {
  'GET /v1/desktop/auth/authorize': authorize,
  'GET /v1/github/callback': githubCallback,
  'POST /v1/desktop/auth/session': session,
  'POST /v1/desktop/auth/refresh': refresh,
  'POST /v1/desktop/auth/capabilities': capabilitiesRoute,
  'POST /v1/desktop/auth/profile': profileRoute,
  'POST /v1/desktop/auth/org': orgRoute,
  'POST /v1/desktop/auth/logout': logout,
  'POST /v1/desktop/auth/relay-token': relayToken,
  'POST /v1/desktop/auth/connector-token': connectorToken,
  'GET /v1/desktop/account/deletion': deletionPreview,
  'POST /v1/desktop/account/deletion': deletionStart,
  'POST /v1/server-sign-in/requests': startRequest,
  'POST /v1/server-sign-in/requests/poll': pollRequest,
  'POST /v1/server-sign-in/requests/close': closeRequest,
  'GET /server-sign-in': verificationPage,
  'GET /server-sign-in/start': startBrowser,
  'POST /server-sign-in/decide': decide,
  'GET /server-sign-in/done': () => donePage(),
  'GET /v1/desktop/auth/server-sign-in/code': (ctx) => codePage(ctx),
  'GET /.well-known/jwks.json': async (ctx) => json(await jwks(ctx.env), 200, { 'cache-control': 'public, max-age=300' }),
  'GET /.well-known/openid-configuration': (ctx) => json(discovery(ctx.issuer), 200, { 'cache-control': 'public, max-age=300' }),
  'GET /health': () => json({ ok: true }),
  'GET /': () => page('Blackfish Cloud', '<p>Sign-in for Blackfish. Nothing to see here; sign in from the app.</p>')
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
        return clientProbe(ctx, decodeURIComponent(probe[1]!))
      }
      const handler = ROUTES[`${request.method} ${pathname}`]
      return handler ? await handler(ctx) : fail(404, 'not_found')
    } catch (error) {
      if (error instanceof HttpError) {
        return fail(error.status, error.code)
      }
      // Never the error itself: it can carry request details.
      console.error('blackfish-login: unhandled', error instanceof Error ? error.name : 'unknown')
      return fail(500, 'server_error')
    }
  }
} satisfies ExportedHandler<Env>
