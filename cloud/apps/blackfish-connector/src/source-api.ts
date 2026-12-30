// BAD-1896. What a bot does in a source, by ref (action-messages.ts): post, read, react, edit and
// delete, as the GitHub App (an installation token) and with the Linear organization's or Slack
// team's posting token. Refs name places by their stable ids only:
//   github:<installation>:<repo id>[:<issue or PR number>[:<comment id>]]
//   linear:<organization>:<issue id>[::<comment id>]
//   slack:<team>:<channel>[:<thread ts>][:<message ts>]
import { z } from 'zod'
import { redactPostText } from '../../../../src/shared/connectors/connector-post-redaction'
import {
  formatConnectorRef,
  type ConnectorRef
} from '../../../packages/connector-contract/src/action-messages'
import { sourceUrl, type Env } from './env'
import { call, installationToken, PostUnavailable, postToken, USER_AGENT } from './posting'

export class ActionRefused extends Error {
  constructor(
    readonly refusal: string,
    message: string
  ) {
    super(message)
  }
}

export type ReadMessage = {
  ref: string
  label: string
  author: string
  text: string
  at: number
  url?: string
}
export type Posted = { target: { ref: string; label: string }; url?: string }

const LIMIT = 20

async function github(
  env: Env,
  installationId: string,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const token = await installationToken(env, installationId)
  return fetch(`${sourceUrl(env, 'githubApi')}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': USER_AGENT
    },
    signal: AbortSignal.timeout(15_000)
  })
}

async function githubJson<T extends z.ZodType>(
  env: Env,
  installationId: string,
  path: string,
  schema: T,
  init: RequestInit = {}
): Promise<z.infer<T>> {
  const response = await github(env, installationId, path, init)
  if (response.status === 404) {
    throw new ActionRefused(
      'not_found',
      'GitHub has no such issue, pull request or comment the app can see.'
    )
  }
  if (!response.ok) {
    throw new PostUnavailable(`GitHub answered ${response.status}`)
  }
  const parsed = schema.safeParse(response.status === 204 ? undefined : await response.json())
  if (!parsed.success) {
    throw new PostUnavailable('GitHub answered an unexpected body')
  }
  return parsed.data
}

/** owner/repo of a repository id the installation reaches. */
async function repoName(env: Env, installationId: string, repoId: string): Promise<string> {
  const repo = await githubJson(
    env,
    installationId,
    `/repositories/${encodeURIComponent(repoId)}`,
    z.object({ full_name: z.string().regex(/^[^/]+\/[^/]+$/) })
  )
  return repo.full_name.split('/').map(encodeURIComponent).join('/')
}

async function slack<T extends z.ZodType>(
  env: Env,
  teamId: string,
  method: string,
  body: Record<string, unknown>,
  schema: T
): Promise<z.infer<T>> {
  const token = await postToken(env, 'slack', teamId)
  const answer = await call(
    `${sourceUrl(env, 'slackApi')}/api/${method}`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify(body)
    },
    z.looseObject({ ok: z.boolean(), error: z.string().optional() })
  )
  if (!answer.ok) {
    if (
      answer.error === 'channel_not_found' ||
      answer.error === 'not_in_channel' ||
      answer.error === 'message_not_found' ||
      answer.error === 'thread_not_found'
    ) {
      throw new ActionRefused(
        'not_found',
        `Slack answered ${answer.error}: the bot's app is not in that channel, or the message is gone.`
      )
    }
    if (answer.error === 'cant_update_message' || answer.error === 'cant_delete_message') {
      throw new ActionRefused('not_own', "Only the bot's own messages can be edited or deleted.")
    }
    throw new PostUnavailable(`Slack ${method} answered ${answer.error ?? 'an error'}`)
  }
  const parsed = schema.safeParse(answer)
  if (!parsed.success) {
    throw new PostUnavailable(`Slack ${method} answered an unexpected body`)
  }
  return parsed.data
}

async function linear<T extends z.ZodType>(
  env: Env,
  organizationId: string,
  query: string,
  variables: Record<string, unknown>,
  schema: T
): Promise<z.infer<T>> {
  const token = await postToken(env, 'linear', organizationId)
  const answer = await call(
    `${sourceUrl(env, 'linearApi')}/graphql`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables })
    },
    z.object({
      data: z.unknown().optional(),
      errors: z.array(z.object({ message: z.string() })).optional()
    })
  )
  if (answer.errors?.length || !answer.data) {
    throw new ActionRefused(
      'not_found',
      `Linear refused it: ${answer.errors?.[0]?.message.slice(0, 200) ?? 'no data'}`
    )
  }
  const parsed = schema.safeParse(answer.data)
  if (!parsed.success) {
    throw new PostUnavailable('Linear answered an unexpected body')
  }
  return parsed.data
}

const ref = (value: ConnectorRef): string => formatConnectorRef(value)
const msTs = (ts: string): number => Math.round(Number(ts) * 1000) || 0

function needsThread(at: ConnectorRef): string {
  if (!at.threadId) {
    throw new ActionRefused('bad_ref', 'Name an issue or pull request, not a whole repository.')
  }
  return at.threadId
}

function needsMessage(at: ConnectorRef): string {
  if (!at.messageId) {
    throw new ActionRefused('bad_ref', 'Name a message (a comment), not a place.')
  }
  return at.messageId
}

/** Posts text in a place or thread; where it went. Keys and tokens come out (BAD-2243), for a host that sends them. */
export async function postAt(env: Env, at: ConnectorRef, written: string): Promise<Posted> {
  const text = redactPostText(written)
  if (at.source === 'github') {
    const number = needsThread(at)
    const repo = await repoName(env, at.workspaceId, at.containerId)
    const made = await githubJson(
      env,
      at.workspaceId,
      `/repos/${repo}/issues/${encodeURIComponent(number)}/comments`,
      z.object({ id: z.number(), html_url: z.string().url().optional() }),
      {
        method: 'POST',
        body: JSON.stringify({ body: text })
      }
    )
    return {
      target: {
        ref: ref({ ...at, threadId: number, messageId: String(made.id) }),
        label: `${decodeURIComponent(repo)}#${number}`
      },
      ...(made.html_url ? { url: made.html_url } : {})
    }
  }
  if (at.source === 'linear') {
    const made = await linear(
      env,
      at.workspaceId,
      'mutation ($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }',
      { input: { issueId: at.containerId, body: text } },
      z.object({
        commentCreate: z.object({
          success: z.literal(true),
          comment: z.object({ id: z.string(), url: z.string().url().optional() })
        })
      })
    )
    const comment = made.commentCreate.comment
    return {
      target: {
        ref: ref({
          source: 'linear',
          workspaceId: at.workspaceId,
          containerId: at.containerId,
          messageId: comment.id
        }),
        label: 'comment'
      },
      ...(comment.url ? { url: comment.url } : {})
    }
  }
  if (at.source === 'slack') {
    const made = await slack(
      env,
      at.workspaceId,
      'chat.postMessage',
      { channel: at.containerId, text, ...(at.threadId ? { thread_ts: at.threadId } : {}) },
      z.object({ ts: z.string().min(1) })
    )
    return {
      target: {
        ref: ref({
          source: 'slack',
          workspaceId: at.workspaceId,
          containerId: at.containerId,
          ...(at.threadId ? { threadId: at.threadId } : {}),
          messageId: made.ts
        }),
        label: `<#${at.containerId}>`
      }
    }
  }
  throw new ActionRefused('unsupported', `This cloud does not act in ${at.source}.`)
}

/** The newest messages of a thread or place, oldest first. */
export async function readAt(env: Env, at: ConnectorRef, limit = LIMIT): Promise<ReadMessage[]> {
  if (at.source === 'github') {
    const number = needsThread(at)
    const repo = await repoName(env, at.workspaceId, at.containerId)
    const comments = await githubJson(
      env,
      at.workspaceId,
      `/repos/${repo}/issues/${encodeURIComponent(number)}/comments?per_page=${limit}`,
      z.array(
        z.object({
          id: z.number(),
          body: z.string().nullish(),
          created_at: z.string(),
          html_url: z.string().url().optional(),
          user: z.object({ login: z.string() }).nullish()
        })
      )
    )
    return comments.map((comment) => ({
      ref: ref({ ...at, threadId: number, messageId: String(comment.id) }),
      label: `${comment.user?.login ?? 'someone'}: ${(comment.body ?? '').slice(0, 80)}`.slice(
        0,
        200
      ),
      author: (comment.user?.login ?? '').slice(0, 200),
      text: comment.body ?? '',
      at: Date.parse(comment.created_at) || 0,
      ...(comment.html_url ? { url: comment.html_url } : {})
    }))
  }
  if (at.source === 'linear') {
    const read = await linear(
      env,
      at.workspaceId,
      'query ($id: String!, $first: Int!) { issue(id: $id) { comments(first: $first) { nodes { id body createdAt url user { name } } } } }',
      { id: at.containerId, first: limit },
      z.object({
        issue: z.object({
          comments: z.object({
            nodes: z.array(
              z.object({
                id: z.string(),
                body: z.string(),
                createdAt: z.string(),
                url: z.string().url().optional(),
                user: z.object({ name: z.string() }).nullish()
              })
            )
          })
        })
      })
    )
    return read.issue.comments.nodes
      .map((comment) => ({
        ref: ref({
          source: 'linear',
          workspaceId: at.workspaceId,
          containerId: at.containerId,
          messageId: comment.id
        }),
        label: `${comment.user?.name ?? 'someone'}: ${comment.body.slice(0, 80)}`.slice(0, 200),
        author: (comment.user?.name ?? '').slice(0, 200),
        text: comment.body,
        at: Date.parse(comment.createdAt) || 0,
        ...(comment.url ? { url: comment.url } : {})
      }))
      .sort((a, b) => a.at - b.at)
  }
  if (at.source === 'slack') {
    const Messages = z.object({
      messages: z.array(
        z.object({
          ts: z.string(),
          text: z.string().optional(),
          user: z.string().optional(),
          thread_ts: z.string().optional()
        })
      )
    })
    const read = at.threadId
      ? await slack(
          env,
          at.workspaceId,
          'conversations.replies',
          { channel: at.containerId, ts: at.threadId, limit },
          Messages
        )
      : await slack(
          env,
          at.workspaceId,
          'conversations.history',
          { channel: at.containerId, limit },
          Messages
        )
    return read.messages
      .map((message) => ({
        ref: ref({
          source: 'slack',
          workspaceId: at.workspaceId,
          containerId: at.containerId,
          ...(message.thread_ts ? { threadId: message.thread_ts } : {}),
          messageId: message.ts
        }),
        label: `${message.user ?? 'someone'}: ${(message.text ?? '').slice(0, 80)}`.slice(0, 200),
        author: (message.user ?? '').slice(0, 200),
        text: message.text ?? '',
        at: msTs(message.ts)
      }))
      .sort((a, b) => a.at - b.at)
  }
  throw new ActionRefused('unsupported', `This cloud does not act in ${at.source}.`)
}

// GitHub takes eight reactions; a Slack-style name maps to the nearest.
const GITHUB_REACTIONS: Record<string, string> = {
  '+1': '+1',
  thumbsup: '+1',
  '-1': '-1',
  thumbsdown: '-1',
  laugh: 'laugh',
  smile: 'laugh',
  confused: 'confused',
  heart: 'heart',
  hooray: 'hooray',
  tada: 'hooray',
  rocket: 'rocket',
  eyes: 'eyes'
}

/** Adds (or, for Slack, removes) a reaction on one message. */
export async function reactAt(
  env: Env,
  at: ConnectorRef,
  emoji: string,
  remove: boolean
): Promise<void> {
  const name = emoji.replace(/^:|:$/g, '')
  const messageId = needsMessage(at)
  if (at.source === 'github') {
    const content = GITHUB_REACTIONS[name]
    if (!content || remove) {
      throw new ActionRefused(
        'unsupported',
        `GitHub takes only ${Object.keys(GITHUB_REACTIONS).join(', ')}, and a bot cannot take one back here.`
      )
    }
    const repo = await repoName(env, at.workspaceId, at.containerId)
    await githubJson(
      env,
      at.workspaceId,
      `/repos/${repo}/issues/comments/${encodeURIComponent(messageId)}/reactions`,
      z.unknown(),
      { method: 'POST', body: JSON.stringify({ content }) }
    )
    return
  }
  if (at.source === 'linear') {
    if (remove) {
      throw new ActionRefused('unsupported', 'A Linear reaction cannot be taken back here.')
    }
    await linear(
      env,
      at.workspaceId,
      'mutation ($input: ReactionCreateInput!) { reactionCreate(input: $input) { success } }',
      { input: { commentId: messageId, emoji: name } },
      z.object({ reactionCreate: z.object({ success: z.literal(true) }) })
    )
    return
  }
  if (at.source === 'slack') {
    try {
      await slack(
        env,
        at.workspaceId,
        remove ? 'reactions.remove' : 'reactions.add',
        { channel: at.containerId, timestamp: messageId, name },
        z.unknown()
      )
    } catch (error) {
      if (error instanceof PostUnavailable && /already_reacted|no_reaction/.test(error.message)) {
        return
      }
      throw error
    }
    return
  }
  throw new ActionRefused('unsupported', `This cloud does not act in ${at.source}.`)
}

const NOT_OWN = 'The bot did not write that comment: it edits and deletes only its own.'

/**
 * BAD-1916: the installation token and the posting token can change anyone's comment, so a GitHub
 * or Linear comment is read first and taken only when the bot's app wrote it, on the issue the ref
 * names. Slack refuses another user's message itself (cant_update_message, cant_delete_message).
 */
async function ownCommentOnly(env: Env, at: ConnectorRef, messageId: string): Promise<void> {
  if (at.source === 'github') {
    const repo = await repoName(env, at.workspaceId, at.containerId)
    const comment = await githubJson(
      env,
      at.workspaceId,
      `/repos/${repo}/issues/comments/${encodeURIComponent(messageId)}`,
      z.object({
        issue_url: z.string(),
        user: z.object({ id: z.number(), login: z.string(), type: z.string() }).nullish(),
        performed_via_github_app: z.object({ id: z.number() }).nullish()
      })
    )
    if (at.threadId && !comment.issue_url.endsWith(`/issues/${at.threadId}`)) {
      throw new ActionRefused(
        'not_found',
        'That comment is not on the issue or pull request the ref names.'
      )
    }
    const appId = env.GITHUB_APP_ID?.trim()
    const bot = comment.user?.type === 'Bot' ? comment.user : null
    const byApp =
      (appId !== undefined &&
        appId !== '' &&
        String(comment.performed_via_github_app?.id ?? '') === appId) ||
      (bot !== null &&
        ((env.GITHUB_APP_SLUG && bot.login === `${env.GITHUB_APP_SLUG}[bot]`) ||
          (env.GITHUB_APP_BOT_USER_ID && String(bot.id) === env.GITHUB_APP_BOT_USER_ID)))
    if (!byApp) {
      throw new ActionRefused('not_own', NOT_OWN)
    }
    return
  }
  if (at.source === 'linear') {
    const read = await linear(
      env,
      at.workspaceId,
      'query ($id: String!) { viewer { id } comment(id: $id) { user { id } issue { id identifier } } }',
      { id: messageId },
      z.object({
        viewer: z.object({ id: z.string().min(1) }),
        comment: z.object({
          user: z.object({ id: z.string() }).nullish(),
          issue: z.object({ id: z.string(), identifier: z.string() }).nullish()
        })
      })
    )
    const issue = read.comment.issue
    if (!issue || (issue.id !== at.containerId && issue.identifier !== at.containerId)) {
      throw new ActionRefused('not_found', 'That comment is not on the issue the ref names.')
    }
    if (read.comment.user?.id !== read.viewer.id) {
      throw new ActionRefused('not_own', NOT_OWN)
    }
  }
}

/** Replaces the text of the bot's own message. */
export async function editAt(env: Env, at: ConnectorRef, written: string): Promise<void> {
  const text = redactPostText(written)
  const messageId = needsMessage(at)
  await ownCommentOnly(env, at, messageId)
  if (at.source === 'github') {
    const repo = await repoName(env, at.workspaceId, at.containerId)
    await githubJson(
      env,
      at.workspaceId,
      `/repos/${repo}/issues/comments/${encodeURIComponent(messageId)}`,
      z.unknown(),
      { method: 'PATCH', body: JSON.stringify({ body: text }) }
    )
  } else if (at.source === 'linear') {
    await linear(
      env,
      at.workspaceId,
      'mutation ($id: String!, $input: CommentUpdateInput!) { commentUpdate(id: $id, input: $input) { success } }',
      { id: messageId, input: { body: text } },
      z.object({ commentUpdate: z.object({ success: z.literal(true) }) })
    )
  } else if (at.source === 'slack') {
    await slack(
      env,
      at.workspaceId,
      'chat.update',
      { channel: at.containerId, ts: messageId, text },
      z.unknown()
    )
  } else {
    throw new ActionRefused('unsupported', `This cloud does not act in ${at.source}.`)
  }
}

/** Deletes the bot's own message. */
export async function deleteAt(env: Env, at: ConnectorRef): Promise<void> {
  const messageId = needsMessage(at)
  await ownCommentOnly(env, at, messageId)
  if (at.source === 'github') {
    const repo = await repoName(env, at.workspaceId, at.containerId)
    await githubJson(
      env,
      at.workspaceId,
      `/repos/${repo}/issues/comments/${encodeURIComponent(messageId)}`,
      z.unknown(),
      { method: 'DELETE' }
    )
  } else if (at.source === 'linear') {
    await linear(
      env,
      at.workspaceId,
      'mutation ($id: String!) { commentDelete(id: $id) { success } }',
      { id: messageId },
      z.object({ commentDelete: z.object({ success: z.literal(true) }) })
    )
  } else if (at.source === 'slack') {
    await slack(
      env,
      at.workspaceId,
      'chat.delete',
      { channel: at.containerId, ts: messageId },
      z.unknown()
    )
  } else {
    throw new ActionRefused('unsupported', `This cloud does not act in ${at.source}.`)
  }
}
