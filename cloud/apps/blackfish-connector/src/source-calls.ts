// How source-api.ts calls each source: as the GitHub App, or with the Linear organization's or Slack
// team's posting token. A refusal the bot can act on is an ActionRefused.
import { z } from 'zod'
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

export async function githubJson<T extends z.ZodType>(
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
export async function repoName(env: Env, installationId: string, repoId: string): Promise<string> {
  const repo = await githubJson(
    env,
    installationId,
    `/repositories/${encodeURIComponent(repoId)}`,
    z.object({ full_name: z.string().regex(/^[^/]+\/[^/]+$/) })
  )
  return repo.full_name.split('/').map(encodeURIComponent).join('/')
}

export async function slack<T extends z.ZodType>(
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

export async function linear<T extends z.ZodType>(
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
