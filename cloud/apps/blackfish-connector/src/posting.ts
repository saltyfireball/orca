// BAD-1893. Posts a bot's reply where its conversation is: a GitHub issue or pull request comment as
// the GitHub App (an installation token minted from the app's key), a Linear comment and a Slack
// thread message with the workspace's posting token the operator set (post_tokens, encrypted).
import { importPKCS8, SignJWT } from 'jose'
import { z } from 'zod'
import { redactPostText } from '../../../../src/shared/connectors/connector-post-redaction'
import { boxOpen, boxSeal, fromBase64Url, toBase64Url } from './crypto'
import { sourceUrl, type Env } from './env'
import type { PostTarget } from './events'
import { linearBearer } from './linear-app'
import { ensureSchema } from './schema'

export class PostUnavailable extends Error {}

const TIMEOUT_MS = 15_000
export const USER_AGENT = 'blackfish-connector'

export async function call<T extends z.ZodType>(
  url: string,
  init: RequestInit,
  schema: T
): Promise<z.infer<T>> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) {
    throw new PostUnavailable(`${new URL(url).pathname} answered ${response.status}`)
  }
  const parsed = schema.safeParse(await response.json())
  if (!parsed.success) {
    throw new PostUnavailable(`${new URL(url).pathname} answered an unexpected body`)
  }
  return parsed.data
}

// DER for a PKCS#1 RSA key wrapped as PKCS#8, which WebCrypto imports (GitHub hands out PKCS#1).
function derLength(length: number): number[] {
  if (length < 0x80) {
    return [length]
  }
  const bytes: number[] = []
  for (let rest = length; rest > 0; rest >>= 8) {
    bytes.unshift(rest & 0xff)
  }
  return [0x80 | bytes.length, ...bytes]
}
const der = (tag: number, body: number[]): number[] => [tag, ...derLength(body.length), ...body]

export function pkcs1ToPkcs8Pem(pem: string): string {
  if (pem.includes('BEGIN PRIVATE KEY')) {
    return pem
  }
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const pkcs1 = [...fromBase64Url(body.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))]
  const algorithm = der(0x30, [
    ...der(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]),
    0x05,
    0x00
  ])
  const wrapped = der(0x30, [...der(0x02, [0x00]), ...algorithm, ...der(0x04, pkcs1)])
  const b64 = toBase64Url(new Uint8Array(wrapped)).replace(/-/g, '+').replace(/_/g, '/')
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
  return `-----BEGIN PRIVATE KEY-----\n${padded.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
}

// Per isolate: an installation's token until a few minutes before it expires.
const installationTokens = new Map<string, { token: string; until: number }>()

export async function installationToken(env: Env, installationId: string): Promise<string> {
  const cached = installationTokens.get(installationId)
  if (cached && cached.until > Date.now()) {
    return cached.token
  }
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
    throw new PostUnavailable('the GitHub App key is not set')
  }
  const key = await importPKCS8(
    pkcs1ToPkcs8Pem(env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, '\n')),
    'RS256'
  )
  const now = Math.floor(Date.now() / 1000)
  const appJwt = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(env.GITHUB_APP_ID)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 540)
    .sign(key)
  const minted = await call(
    `${sourceUrl(env, 'githubApi')}/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${appJwt}`,
        accept: 'application/vnd.github+json',
        'user-agent': USER_AGENT
      }
    },
    z.object({ token: z.string().min(1), expires_at: z.string() })
  )
  const expires = Date.parse(minted.expires_at)
  installationTokens.set(installationId, {
    token: minted.token,
    until: (Number.isFinite(expires) ? expires : Date.now() + 3_600_000) - 5 * 60_000
  })
  return minted.token
}

/** Sets (or, with null, forgets) the token the cloud posts with in one Linear or Slack workspace. */
export async function setPostToken(
  env: Env,
  source: 'linear' | 'slack',
  workspaceId: string,
  token: string | null
): Promise<void> {
  await ensureSchema(env.DB)
  if (token === null) {
    await env.DB.prepare('DELETE FROM post_tokens WHERE source = ? AND workspace_id = ?')
      .bind(source, workspaceId)
      .run()
    return
  }
  if (!env.TOKEN_KEY) {
    throw new PostUnavailable('TOKEN_KEY is not set')
  }
  await env.DB.prepare(
    'INSERT INTO post_tokens (source, workspace_id, token) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET token = excluded.token'
  )
    .bind(source, workspaceId, await boxSeal(env.TOKEN_KEY, token))
    .run()
}

export async function postToken(
  env: Env,
  source: 'linear' | 'slack',
  workspaceId: string
): Promise<string> {
  await ensureSchema(env.DB)
  const row = await env.DB.prepare(
    'SELECT token FROM post_tokens WHERE source = ? AND workspace_id = ?'
  )
    .bind(source, workspaceId)
    .first<{ token: string }>()
  const token = row && env.TOKEN_KEY ? await boxOpen(env.TOKEN_KEY, row.token) : null
  if (!token) {
    throw new PostUnavailable(`no posting token for that ${source} workspace`)
  }
  // BAD-1927: an installed Linear app's token is refreshed before it expires.
  return source === 'linear' ? linearBearer(env, workspaceId, token) : token
}

/**
 * BAD-1927: who a Linear organization's posting token is, read through the same token path a post
 * takes (refreshed when due). An installed app answers as its app user (`app: true`).
 */
export async function linearPostingViewer(
  env: Env,
  organizationId: string
): Promise<{
  id: string
  name: string
  displayName?: string
  app: boolean
  organization: { id: string; name: string }
}> {
  const token = await postToken(env, 'linear', organizationId)
  const read = await call(
    `${sourceUrl(env, 'linearApi')}/graphql`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: '{ viewer { id name displayName app } organization { id name } }'
      })
    },
    z.object({
      data: z.object({
        viewer: z.object({
          id: z.string().min(1),
          name: z.string(),
          displayName: z.string().nullish(),
          app: z.boolean().nullish()
        }),
        organization: z.object({ id: z.string().min(1), name: z.string() })
      })
    })
  )
  const { viewer, organization } = read.data
  return {
    id: viewer.id,
    name: viewer.name,
    ...(viewer.displayName ? { displayName: viewer.displayName } : {}),
    app: viewer.app === true,
    organization
  }
}

/** Records the Linear agent session a conversation's next reply answers (the newest one wins). */
export async function openLinearSession(
  env: Env,
  organizationId: string,
  issueId: string,
  sessionId: string
): Promise<void> {
  await ensureSchema(env.DB)
  await env.DB.prepare(
    'INSERT INTO linear_sessions (conversation_id, session_id, at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET session_id = excluded.session_id, at = excluded.at'
  )
    .bind(`${organizationId}:${issueId}`, sessionId, Date.now())
    .run()
}

/** Closes a Linear agent session still waiting for its answer; false when something answered it first. */
export async function closeLinearSession(
  env: Env,
  organizationId: string,
  issueId: string,
  sessionId: string
): Promise<boolean> {
  await ensureSchema(env.DB)
  const done = await env.DB.prepare(
    'DELETE FROM linear_sessions WHERE conversation_id = ? AND session_id = ?'
  )
    .bind(`${organizationId}:${issueId}`, sessionId)
    .run()
  return (done.meta.changes ?? 0) > 0
}

/** Takes (and forgets) the session a reply on this Linear issue answers, if one waits. */
async function takeLinearSession(
  env: Env,
  organizationId: string,
  issueId: string
): Promise<string | null> {
  await ensureSchema(env.DB)
  const row = await env.DB.prepare(
    'DELETE FROM linear_sessions WHERE conversation_id = ? RETURNING session_id'
  )
    .bind(`${organizationId}:${issueId}`)
    .first<{ session_id: string }>()
  return row?.session_id ?? null
}

export type LinearActivity =
  | { type: 'thought'; body: string }
  | { type: 'response'; body: string }
  | { type: 'error'; body: string }

/** Sends one agent activity to a Linear agent session as the installed app; the activity's id. */
export async function linearActivity(
  env: Env,
  organizationId: string,
  sessionId: string,
  content: LinearActivity
): Promise<string> {
  const token = await postToken(env, 'linear', organizationId)
  const sent = await call(
    `${sourceUrl(env, 'linearApi')}/graphql`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query:
          'mutation ($input: AgentActivityCreateInput!) { agentActivityCreate(input: $input) { success agentActivity { id } } }',
        variables: { input: { agentSessionId: sessionId, content } }
      })
    },
    z.object({
      data: z.object({
        agentActivityCreate: z.object({
          success: z.literal(true),
          agentActivity: z.object({ id: z.string().min(1) })
        })
      })
    })
  )
  return sent.data.agentActivityCreate.agentActivity.id
}

/**
 * Posts `text` where the conversation is; the source's id of the new message. Keys and tokens come
 * out here too (BAD-2196): an older host sends them as its bot wrote them.
 */
export async function postReply(env: Env, target: PostTarget, written: string): Promise<string> {
  const text = redactPostText(written)
  if (target.source === 'github') {
    const token = await installationToken(env, target.installationId)
    const posted = await call(
      `${sourceUrl(env, 'githubApi')}/repos/${target.fullName.split('/').map(encodeURIComponent).join('/')}/issues/${target.number}/comments`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'user-agent': USER_AGENT
        },
        body: JSON.stringify({ body: text })
      },
      z.object({ id: z.number() })
    )
    return String(posted.id)
  }
  if (target.source === 'linear') {
    // A mention of the app user opened an agent session: the answer is its response activity, which
    // Linear shows as the app's reply in that thread. A session Linear no longer takes gets a comment.
    const sessionId = await takeLinearSession(env, target.organizationId, target.issueId)
    if (sessionId) {
      try {
        return await linearActivity(env, target.organizationId, sessionId, {
          type: 'response',
          body: text
        })
      } catch (error) {
        if (!(error instanceof PostUnavailable)) {
          throw error
        }
        console.warn(
          '[blackfish-connector] agent session response not taken, posting a comment',
          error.message
        )
      }
    }
    const token = await postToken(env, 'linear', target.organizationId)
    const posted = await call(
      `${sourceUrl(env, 'linearApi')}/graphql`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          query:
            'mutation ($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }',
          variables: { input: { issueId: target.issueId, body: text } }
        })
      },
      z.object({
        data: z.object({
          commentCreate: z.object({
            success: z.literal(true),
            comment: z.object({ id: z.string().min(1) })
          })
        })
      })
    )
    return posted.data.commentCreate.comment.id
  }
  const token = await postToken(env, 'slack', target.teamId)
  const posted = await call(
    `${sourceUrl(env, 'slackApi')}/api/chat.postMessage`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({ channel: target.channel, thread_ts: target.threadTs, text })
    },
    z.object({ ok: z.boolean(), ts: z.string().optional(), error: z.string().optional() })
  )
  // BAD-1934: Slack answers a refusal with 200 and its error code, which the log names.
  if (!posted.ok || !posted.ts) {
    throw new PostUnavailable(`chat.postMessage answered ${posted.error ?? 'no message'}`)
  }
  return posted.ts
}

/** Posts `text` where the thread is once per (host, replyId): a repeat answers the first message. */
export async function postOnce(
  env: Env,
  hostId: string,
  replyId: string,
  target: PostTarget,
  text: string
): Promise<string> {
  await ensureSchema(env.DB)
  const done = await env.DB.prepare(
    'SELECT message_id FROM replies WHERE host_id = ? AND reply_id = ?'
  )
    .bind(hostId, replyId)
    .first<{ message_id: string }>()
  if (done) {
    return done.message_id
  }
  const messageId = await postReply(env, target, text)
  await env.DB.prepare(
    'INSERT INTO replies (host_id, reply_id, message_id, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'
  )
    .bind(hostId, replyId, messageId, Date.now())
    .run()
  return messageId
}
