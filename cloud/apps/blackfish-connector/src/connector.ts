// The connector contract's routes (cloud/packages/connector-contract/src/connector-endpoints.ts) for
// a signed-in host: hello, poll, acks and events carry its bots' event rules and their trigger
// deliveries; the account's state routes answer what this cloud knows. A route not served here
// answers 404, which the desktop reads as a plain failure.
import { CONNECTOR_PATHS } from '../../../packages/connector-contract/src/connector-endpoints'
import { CONNECTOR_LIMITS } from '../../../packages/connector-contract/src/connector-limits'
import { ConnectorHelloRequestSchema } from '../../../packages/connector-contract/src/hello-messages'
import { ConnectorAcksRequestSchema, ConnectorPollRequestSchema } from '../../../packages/connector-contract/src/delivery-messages'
import { z } from 'zod'
import { authenticate } from './auth'
import { installationsOf, type HostIdentity } from './directory'
import type { Env } from './env'
import { json, noContent, readJson, refuse } from './http'

const HelloRevBody = z.object({ v: z.literal(1), helloRev: z.number().int().nonnegative() })

function queue(env: Env, host: HostIdentity) {
  return env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(host.hostId))
}

function holdMs(env: Env, asked: number | undefined): number {
  const configured = Number(env.POLL_HOLD_MS ?? '25000')
  const cap = Math.min(Number.isFinite(configured) ? configured : 25_000, CONNECTOR_LIMITS.pollTimeoutMs - 10_000)
  return Math.max(0, Math.min(asked ?? cap, cap))
}

export async function connector(env: Env, request: Request, path: string): Promise<Response> {
  const host = await authenticate(env, request)
  if (!host) {
    return refuse(401, 'invalid_token')
  }
  const method = request.method
  const body = async <T extends z.ZodType>(schema: T): Promise<z.infer<T> | Response> => {
    const read = await readJson(request, CONNECTOR_LIMITS.maxRequestBytes)
    if (!read.ok) {
      return refuse(read.status, read.status === 413 ? 'request_too_large' : 'invalid_request')
    }
    const parsed = schema.safeParse(read.value)
    return parsed.success ? parsed.data : refuse(400, 'invalid_request')
  }
  if (path === CONNECTOR_PATHS.hello && method === 'PUT') {
    const hello = await body(ConnectorHelloRequestSchema)
    if (hello instanceof Response) return hello
    return json(await queue(env, host).sayHello(hello))
  }
  if (path === CONNECTOR_PATHS.poll && method === 'POST') {
    const poll = await body(ConnectorPollRequestSchema)
    if (poll instanceof Response) return poll
    const answer = await queue(env, host).poll(poll.helloRev, holdMs(env, poll.holdMs))
    return json(answer.body, answer.status)
  }
  if (path === CONNECTOR_PATHS.acks && method === 'POST') {
    const acks = await body(ConnectorAcksRequestSchema)
    if (acks instanceof Response) return acks
    return (await queue(env, host).acks(acks.helloRev, acks.acks)) ? noContent() : refuse(409, 'hello_required')
  }
  // Turn events are what a source thread shows; with no thread posting here they are taken and dropped.
  if (path === CONNECTOR_PATHS.events && method === 'POST') {
    const events = await body(HelloRevBody.passthrough())
    if (events instanceof Response) return events
    return (await queue(env, host).isCurrent(events.helloRev)) ? noContent() : refuse(409, 'hello_required')
  }
  if (path === CONNECTOR_PATHS.accessRequests && method === 'GET') {
    return json({ requests: [] })
  }
  if (path === CONNECTOR_PATHS.links && method === 'GET') {
    const owned = await installationsOf(env.DB, host.accountId)
    return json({
      links: owned.flatMap((row) =>
        row.ownerUserId && row.source !== 'github'
          ? [{ source: row.source, workspaceId: row.workspaceId, workspaceName: row.workspaceName, userId: row.ownerUserId, name: '', linkedAt: row.createdAt }]
          : []
      )
    })
  }
  if (path === `${CONNECTOR_PATHS.github}/state` && method === 'GET') {
    const owned = await installationsOf(env.DB, host.accountId)
    const slug = env.GITHUB_APP_SLUG ?? 'blackfish'
    return json({
      installUrl: `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`,
      account: null,
      installations: owned
        .filter((row) => row.source === 'github' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(row.workspaceName))
        .map((row) => ({ installationId: row.workspaceId, accountLogin: row.workspaceName, repositories: null })),
      defaultBotId: null
    })
  }
  if (path === `${CONNECTOR_PATHS.linear}/state` && method === 'GET') {
    const owned = await installationsOf(env.DB, host.accountId)
    return json({
      installUrl: 'https://linear.app/settings/api',
      workspaces: owned
        .filter((row) => row.source === 'linear')
        .map((row) => ({
          workspaceId: row.workspaceId,
          name: row.workspaceName,
          urlKey: '',
          installed: true,
          userId: row.ownerUserId ?? '',
          userName: '',
          defaultBotId: null
        }))
    })
  }
  return refuse(404, 'not_found')
}
