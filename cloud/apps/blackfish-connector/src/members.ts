// BAD-1896. Member lookups for a bot's Who can ask: a Linear workspace's active members by name (with
// the organization's posting token), and a GitHub user by exact login. Only a workspace the calling
// account reaches (its own installation, or one a connect trip proved) is read.
import { z } from 'zod'
import { GITHUB_LOGIN_PATTERN } from '../../../packages/connector-contract/src/github-messages'
import { installationsOf } from './directory'
import type { HostIdentity } from './directory'
import { sourceUrl, type Env } from './env'
import { json, refuse } from './http'
import { accessOf, linksOf } from './links'
import { call, installationToken, PostUnavailable, postToken, USER_AGENT } from './posting'

const MAX_MEMBERS = 50

/** Whether the account reaches this workspace: it owns its installation, or linked a person there. */
export async function accountReaches(db: D1Database, accountId: string, source: string, workspaceId: string): Promise<boolean> {
  if ((await installationsOf(db, accountId)).some((row) => row.source === source && row.workspaceId === workspaceId)) {
    return true
  }
  if ((await accessOf(db, accountId, source)).some((row) => row.workspaceId === workspaceId)) {
    return true
  }
  return (await linksOf(db, accountId, source)).some((row) => row.workspaceId === workspaceId)
}

const LinearUsers = z.object({
  data: z.object({
    users: z.object({
      nodes: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          displayName: z.string().nullish(),
          avatarUrl: z.string().nullish(),
          active: z.boolean().nullish(),
          guest: z.boolean().nullish(),
          app: z.boolean().nullish()
        })
      ),
      pageInfo: z.object({ hasNextPage: z.boolean() })
    })
  })
})

export async function linearMembers(env: Env, host: HostIdentity, workspaceId: string, query: string): Promise<Response> {
  if (!(await accountReaches(env.DB, host.accountId, 'linear', workspaceId))) {
    return refuse(404, 'not_linked')
  }
  const words = query.trim().slice(0, 100)
  try {
    const token = await postToken(env, 'linear', workspaceId)
    const read = await call(
      `${sourceUrl(env, 'linearApi')}/graphql`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          query: `query ($q: String!, $first: Int!) { users(first: $first, filter: { or: [{ name: { containsIgnoreCase: $q } }, { displayName: { containsIgnoreCase: $q } }] }) { nodes { id name displayName avatarUrl active guest app } pageInfo { hasNextPage } } }`,
          variables: { q: words, first: MAX_MEMBERS }
        })
      },
      LinearUsers
    )
    const members = read.data.users.nodes
      .filter((user) => user.active !== false && user.guest !== true && user.app !== true)
      .map((user) => ({
        id: user.id,
        name: user.name,
        ...(user.displayName ? { handle: user.displayName } : {}),
        ...(user.avatarUrl?.startsWith('https://') ? { avatarUrl: user.avatarUrl } : {})
      }))
    return json({ members, complete: !read.data.users.pageInfo.hasNextPage })
  } catch (error) {
    if (error instanceof PostUnavailable) {
      return refuse(503, 'source_unavailable')
    }
    throw error
  }
}

const GitHubUser = z.object({ id: z.number().int().positive(), login: z.string(), type: z.string().optional() })

export async function gitHubUsers(env: Env, host: HostIdentity, query: string): Promise<Response> {
  const login = query.trim().replace(/^@/, '')
  if (!GITHUB_LOGIN_PATTERN.test(login)) {
    return json({ members: [], complete: true })
  }
  // Read as one of the account's installations when it has one (a higher rate limit), else anonymously.
  const installation = (await installationsOf(env.DB, host.accountId)).find((row) => row.source === 'github')
  const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'user-agent': USER_AGENT }
  if (installation) {
    try {
      headers.authorization = `Bearer ${await installationToken(env, installation.workspaceId)}`
    } catch (error) {
      if (!(error instanceof PostUnavailable)) throw error
    }
  }
  const response = await fetch(`${sourceUrl(env, 'githubApi')}/users/${encodeURIComponent(login)}`, { headers, signal: AbortSignal.timeout(15_000) })
  if (response.status === 404) {
    return json({ members: [], complete: true })
  }
  const user = response.ok ? GitHubUser.safeParse(await response.json()) : null
  if (!user?.success) {
    return refuse(503, 'source_unavailable')
  }
  // People only: an organization is no one who can ask.
  const people = user.data.type === undefined || user.data.type === 'User' ? [{ id: String(user.data.id), name: user.data.login }] : []
  return json({ members: people, complete: true })
}
