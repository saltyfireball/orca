// Blackfish connector Worker (connector.<domain>, docs/blackfish-cloud.md):
//   /v1/connector/*     the desktop's connector contract (connector.ts)
//   /webhooks/github    GitHub App webhooks
//   /webhooks/linear    Linear webhooks
//   /webhooks/slack     Slack Events API
//   /webhooks/slack/interactions   Slack interactivity (an item ask's buttons, BAD-1896)
//   /hooks/<hookId>[/<key>]        a cloud-hosted webhook's calls (webhooks.ts, BAD-1896)
//   /connect/<source>/callback, /connect/github/setup   the browser's side of a connect trip (connect.ts)
//   /admin/*            the operator's API (admin.ts)
//   /health             liveness
import { admin } from './admin'
import { CONNECT_SOURCES, connectCallback, gitHubSetup } from './connect'
import { connector } from './connector'
import type { Env } from './env'
import { HostQueue } from './host-queue'
import { json, refuse } from './http'
import { githubWebhook, INGRESS_PATHS, linearWebhook, slackInteraction, slackWebhook } from './ingress'
import { WEBHOOK_PATH_PREFIX } from '../../../packages/connector-contract/src/webhook-names'
import { hookCall, pruneWebhookCalls } from './webhooks'
import { ipLimitAnswer, type RouteGroup } from './rate-limit'

export { HostQueue }

/** BAD-1918: the rate-limit group of a path; every route but /health has one. */
function groupOf(path: string): RouteGroup {
  if (path.startsWith('/v1/')) return 'v1'
  if (path.startsWith('/webhooks/')) return 'ingress'
  if (path.startsWith(WEBHOOK_PATH_PREFIX)) return 'hooks'
  if (path.startsWith('/connect/')) return 'connect'
  return 'admin'
}

async function handle(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname
  if (path === '/health') {
    return json({ ok: true, service: 'blackfish-connector' })
  }
  const limited = await ipLimitAnswer(env, request, groupOf(path))
  if (limited) {
    return limited
  }
  if (path.startsWith('/v1/connector/') || path.startsWith('/v1/shares')) {
    return connector(env, request, path)
  }
  if (request.method === 'POST' && path === INGRESS_PATHS.github) {
    return githubWebhook(env, request)
  }
  if (request.method === 'POST' && path === INGRESS_PATHS.linear) {
    return linearWebhook(env, request)
  }
  if (request.method === 'POST' && path === INGRESS_PATHS.slack) {
    return slackWebhook(env, request)
  }
  if (request.method === 'POST' && path === INGRESS_PATHS.slackInteractions) {
    return slackInteraction(env, request)
  }
  if (path.startsWith(WEBHOOK_PATH_PREFIX)) {
    return hookCall(env, request, path)
  }
  if (request.method === 'GET' && path === '/connect/github/setup') {
    return gitHubSetup(env, new URL(request.url))
  }
  const callback = /^\/connect\/([a-z]+)\/callback$/.exec(path)
  const source = CONNECT_SOURCES.find((name) => name === callback?.[1])
  if (request.method === 'GET' && source) {
    return connectCallback(env, source, new URL(request.url))
  }
  if (path.startsWith('/admin/')) {
    return admin(env, request, path)
  }
  return refuse(404, 'not_found')
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env)
    } catch (error) {
      // Only the error's kind: bodies and tokens never reach a log line.
      console.error('[blackfish-connector] request failed', error instanceof Error ? error.name : 'unknown')
      return refuse(500, 'internal')
    }
  },
  // BAD-1918: the hourly sweep of stored webhook calls and counts (wrangler.jsonc triggers).
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await pruneWebhookCalls(env)
  }
} satisfies ExportedHandler<Env>
