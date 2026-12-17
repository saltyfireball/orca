// BAD-1917. Which of a workspace's events an account other than the installation's owner hears: one in
// a public repository or channel, or in a container its person proved they see. A GitHub repository
// or Linear team counts when the person's connect trip listed it (access_scope, refreshed by each
// trip); a private Slack channel, direct message or reaction when the person is in the channel now,
// as Slack's conversations.members says with the team's posting token. Anything unread is not heard.
import { z } from 'zod'
import { sourceUrl, type Env } from './env'
import type { IngressEvent, IngressSource } from './events'
import { accessScope } from './links'
import { call, PostUnavailable, postToken } from './posting'
import { ensureSchema } from './schema'

// How long a channel's member list is trusted; someone removed from a channel stops hearing it after this.
const MEMBERS_MS = 5 * 60_000
const MEMBER_PAGES = 10

const Members = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  members: z.array(z.string()).optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional()
})

/** The channel's members, or null when Slack would not say (no posting token, not in the channel). */
async function slackMembers(env: Env, teamId: string, channel: string): Promise<Set<string> | null> {
  await ensureSchema(env.DB)
  const kept = await env.DB.prepare('SELECT members, at FROM slack_channel_members WHERE team_id = ? AND channel_id = ?').bind(teamId, channel).first<{ members: string; at: number }>()
  if (kept && Date.now() - kept.at < MEMBERS_MS) {
    return new Set(JSON.parse(kept.members) as string[])
  }
  let token: string
  try {
    token = await postToken(env, 'slack', teamId)
  } catch (error) {
    if (error instanceof PostUnavailable) return null
    throw error
  }
  const members: string[] = []
  let cursor = ''
  for (let page = 0; page < MEMBER_PAGES; page++) {
    const listed = await call(
      `${sourceUrl(env, 'slackApi')}/api/conversations.members`,
      { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify({ channel, limit: 1000, ...(cursor ? { cursor } : {}) }) },
      Members
    )
    if (!listed.ok) {
      console.warn('[blackfish-connector] channel members not read', teamId, channel, listed.error ?? 'an error')
      return null
    }
    members.push(...(listed.members ?? []))
    cursor = listed.response_metadata?.next_cursor ?? ''
    if (!cursor) break
  }
  await env.DB.prepare(
    `INSERT INTO slack_channel_members (team_id, channel_id, members, at) VALUES (?, ?, ?, ?)
     ON CONFLICT (team_id, channel_id) DO UPDATE SET members = excluded.members, at = excluded.at`
  )
    .bind(teamId, channel, JSON.stringify(members), Date.now())
    .run()
  return new Set(members)
}

/** The events of one workspace an account that does not own its installation may hear. */
export async function eventsSeenBy(
  env: Env,
  source: IngressSource,
  workspaceId: string,
  account: { accountId: string; userId: string },
  events: IngressEvent[]
): Promise<IngressEvent[]> {
  let scope: Set<string> | null = null
  const seen: IngressEvent[] = []
  for (const event of events) {
    const container = event.container
    if (!container) continue
    if (container.open) {
      seen.push(event)
      continue
    }
    if (source === 'slack') {
      if (!account.userId) continue
      let members: Set<string> | null
      try {
        members = await slackMembers(env, workspaceId, container.id)
      } catch (error) {
        if (!(error instanceof PostUnavailable)) throw error
        members = null
      }
      if (members?.has(account.userId)) seen.push(event)
      continue
    }
    scope ??= await accessScope(env.DB, account.accountId, source, workspaceId)
    if (scope.has(container.id)) seen.push(event)
  }
  return seen
}
