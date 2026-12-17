// The operator's API (Bearer ADMIN_TOKEN): accounts, hosts and their keys, and which account owns a
// Linear organization or Slack team (a GitHub installation records its installer by itself).
//   POST   /admin/accounts       { id, githubUserId?, name? }
//   POST   /admin/hosts          { accountId, name }  -> { hostId, key } (the key is shown once)
//   DELETE /admin/hosts/<id>
//   POST   /admin/installations  { source, workspaceId, accountId?, ownerUserId?, webhookSecret?, mentionNames? }
//   DELETE /admin/installations/<source>/<workspaceId>
//   GET    /admin/hosts/<id>/queue
//   GET    /admin/hosts/<id>/turns  (BAD-1896: each linked conversation's turn state)
//   PUT    /admin/post-tokens    { source, workspaceId, token | null }  (BAD-1893: the token replies post
//                                 with in a Linear organization (an app token) or Slack team (a bot token))
//   POST   /admin/linear/app-install { workspaceId }  -> { authorizeUrl, expiresAt } (BAD-1927: a
//                                 single-use link that installs the Linear app as an app user there)
//   GET    /admin/linear/workspaces/<id>/viewer  (BAD-1927: who the organization's posting token
//                                 posts as, read with that token; the token is never shown)
import { z } from 'zod'
import { sameSecret, readBearer } from './auth'
import { accountExists, createAccount, createKeyedHost, deleteHost, deleteInstallation, upsertInstallation } from './directory'
import type { Env } from './env'
import { json, noContent, readJson, refuse } from './http'
import { startAppInstall } from './linear-app'
import { linearPostingViewer, PostUnavailable, setPostToken } from './posting'

const Id = z.string().min(1).max(128)
const AccountSchema = z.object({ id: Id, githubUserId: z.string().regex(/^\d{1,20}$/).optional(), name: z.string().max(200).optional() })
const HostSchema = z.object({ accountId: Id, name: z.string().min(1).max(200) })
const InstallationSchema = z.object({
  source: z.enum(['github', 'linear', 'slack']),
  workspaceId: Id,
  workspaceName: z.string().max(200).optional(),
  accountId: Id.optional(),
  ownerUserId: Id.optional(),
  webhookSecret: z.string().min(16).max(256).optional(),
  mentionNames: z.array(z.string().min(1).max(64)).max(20).optional()
})

const PostTokenSchema = z.object({
  source: z.enum(['linear', 'slack']),
  workspaceId: Id,
  token: z.string().min(16).max(4096).nullable()
})

export async function admin(env: Env, request: Request, path: string): Promise<Response> {
  const token = readBearer(request)
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 32 || !token || !sameSecret(token, env.ADMIN_TOKEN)) {
    return refuse(401, 'invalid_token')
  }
  const parts = path.split('/').filter(Boolean).slice(1)
  const body = async <T extends z.ZodType>(schema: T): Promise<z.infer<T> | Response> => {
    const read = await readJson(request, 64 * 1024)
    if (!read.ok) {
      return refuse(read.status, 'invalid_request')
    }
    const parsed = schema.safeParse(read.value)
    return parsed.success ? parsed.data : refuse(400, 'invalid_request')
  }
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'accounts') {
    const account = await body(AccountSchema)
    if (account instanceof Response) return account
    await createAccount(env.DB, account)
    return json({ ok: true })
  }
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'hosts') {
    const host = await body(HostSchema)
    if (host instanceof Response) return host
    if (!(await accountExists(env.DB, host.accountId))) {
      return refuse(404, 'unknown_account')
    }
    return json(await createKeyedHost(env.DB, host.accountId, host.name))
  }
  if (request.method === 'DELETE' && parts.length === 2 && parts[0] === 'hosts') {
    return (await deleteHost(env.DB, decodeURIComponent(parts[1]!))) ? noContent() : refuse(404, 'unknown_host')
  }
  if (request.method === 'GET' && parts.length === 3 && parts[0] === 'hosts' && parts[2] === 'queue') {
    const hostId = decodeURIComponent(parts[1]!)
    return json(await env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId)).pending())
  }
  if (request.method === 'GET' && parts.length === 3 && parts[0] === 'hosts' && parts[2] === 'turns') {
    const hostId = decodeURIComponent(parts[1]!)
    return json(await env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId)).turns())
  }
  if (request.method === 'POST' && parts.length === 1 && parts[0] === 'installations') {
    const row = await body(InstallationSchema)
    if (row instanceof Response) return row
    if (row.accountId && !(await accountExists(env.DB, row.accountId))) {
      return refuse(404, 'unknown_account')
    }
    await upsertInstallation(env.DB, row)
    return json({ ok: true })
  }
  if (request.method === 'PUT' && parts.length === 1 && parts[0] === 'post-tokens') {
    const row = await body(PostTokenSchema)
    if (row instanceof Response) return row
    if (row.token !== null && !env.TOKEN_KEY) {
      return refuse(503, 'not_configured')
    }
    await setPostToken(env, row.source, row.workspaceId, row.token)
    return noContent()
  }
  if (request.method === 'POST' && parts.length === 2 && parts[0] === 'linear' && parts[1] === 'app-install') {
    const row = await body(z.object({ workspaceId: Id }))
    if (row instanceof Response) return row
    const started = await startAppInstall(env, request, row.workspaceId)
    return json(started.body, started.status)
  }
  if (request.method === 'GET' && parts.length === 4 && parts[0] === 'linear' && parts[1] === 'workspaces' && parts[3] === 'viewer') {
    try {
      return json(await linearPostingViewer(env, decodeURIComponent(parts[2]!)))
    } catch (error) {
      if (error instanceof PostUnavailable) {
        return json({ error: 'source_unavailable', reason: error.message }, 503)
      }
      throw error
    }
  }
  if (request.method === 'DELETE' && parts.length === 3 && parts[0] === 'installations') {
    await deleteInstallation(env.DB, decodeURIComponent(parts[1]!), decodeURIComponent(parts[2]!))
    return noContent()
  }
  return refuse(404, 'not_found')
}
