// Blackfish connector Worker (connector.<domain>, docs/blackfish-cloud.md):
//   /v1/connector/*     the desktop's connector contract (connector.ts)
//   /webhooks/github    GitHub App webhooks
//   /webhooks/linear    Linear webhooks
//   /webhooks/slack     Slack Events API
//   /admin/*            the operator's API (admin.ts)
//   /health             liveness
import { admin } from './admin'
import { connector } from './connector'
import type { Env } from './env'
import { HostQueue } from './host-queue'
import { json, refuse } from './http'
import { githubWebhook, INGRESS_PATHS, linearWebhook, slackWebhook } from './ingress'

export { HostQueue }

async function handle(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname
  if (path === '/health') {
    return json({ ok: true, service: 'blackfish-connector' })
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
  }
} satisfies ExportedHandler<Env>
