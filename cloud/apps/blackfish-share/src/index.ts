// share.<domain> and feeds.<domain>: Blackfish's share links (artifacts, skills, bots) and the
// static feeds, one Worker. See docs/blackfish-cloud.md for the routes and how to run it.
import { artifactPage, artifactRoute, purgeExpiredArtifacts } from './artifacts'
import { type Account, authenticate, rememberAccount } from './auth'
import type { Env } from './env'
import { feedResponse } from './feeds'
import { errorResponse, HttpError, json } from './http'
import { packageRoute, purgeStalePackageData } from './packages'
import { homePage, shareLandingPage } from './pages'

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname
  const feed = await feedResponse(request, path, env)
  if (feed) {
    return feed
  }
  if (env.FEEDS_HOSTNAME && url.hostname === env.FEEDS_HOSTNAME) {
    throw new HttpError(404, 'not_found', 'Not found.')
  }
  let signedIn: Promise<Account> | null = null
  const account = (): Promise<Account> => {
    signedIn ??= authenticate(request, env).then(async (who) => {
      await rememberAccount(env, who, new Date().toISOString())
      return who
    })
    return signedIn
  }
  const api = artifactRoute(request, env, path, account) ?? packageRoute(request, env, path, account)
  if (api) {
    return api
  }
  if (request.method === 'GET') {
    if (path === '/') {
      return homePage()
    }
    if (path === '/healthz') {
      return json({ ok: true })
    }
    const artifact = /^\/a\/([^/]+)$/.exec(path)
    if (artifact) {
      return artifactPage(env, artifact[1])
    }
    const share = /^\/(skills|bots)\/share\/([^/]+)$/.exec(path)
    if (share) {
      return shareLandingPage(env, share[1] === 'bots' ? 'bot' : 'skill', share[2])
    }
  }
  throw new HttpError(404, 'not_found', 'Not found.')
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env)
    } catch (error) {
      if (error instanceof HttpError) {
        return errorResponse(error)
      }
      console.error('share request failed', error instanceof Error ? error.name : 'unknown')
      return errorResponse(new HttpError(500, 'internal_error', 'The share service failed.'))
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await purgeExpiredArtifacts(env)
    await purgeStalePackageData(env)
  }
} satisfies ExportedHandler<Env>
