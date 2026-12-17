// Linear webhooks (Issue and Comment) as source events.
import type { IngressEvent, SourceMessage } from '../events'
import { mentions } from '../events'
import { defined, id, label, link, quoted, record } from './shape'

/**
 * A Linear agent session event (the app's own webhook, its "Agent session events" category): a
 * mention of the app user opens a session (`created`), and a person's follow-up in it is `prompted`.
 * Linear marks the agent unresponsive unless an activity follows within about 10 seconds.
 */
export type LinearSession = { id: string; action: 'created' | 'prompted'; issueId: string | null }

export type LinearRead = { organizationId: string | null; timestampMs: number; events: IngressEvent[]; session?: LinearSession }

// One message, however many webhooks name it: a comment's Comment event and the agent session it
// opened (or prompted) share its key, so the first one routes it and the other is a duplicate.
export const commentKey = (commentId: string) => `comment:${commentId}`
const issueKey = (issueId: string) => `issue:${issueId}`

/** The organization a payload names, read before its signature is checked (to pick the secret). */
export function linearOrganization(payload: unknown): string | null {
  return id(record(payload).organizationId) ?? null
}

// A mention picked in Linear's editor is stored in markdown as a link to the profile, not as @name:
// `[@Name](https://linear.app/<org>/profiles/<handle>)` (the URL may sit in <...>) or the bare URL.
const PROFILE = String.raw`https://linear\.app/[A-Za-z0-9_-]{1,64}/profiles/([A-Za-z0-9._-]{1,64})`
const PROFILE_MENTION = new RegExp(String.raw`\[[^\]\n]{0,200}\]\(<?${PROFILE}>?\)|<?${PROFILE}>?`, 'g')

/** Linear markdown with each profile mention written as `@handle`, the way mentions are matched. */
export function linearMentionsAsHandles(text: unknown): unknown {
  return typeof text === 'string' ? text.replace(PROFILE_MENTION, (_whole, linked?: string, bare?: string) => `@${linked ?? bare}`) : text
}

export function readLinear(deliveryId: string, payload: unknown, mentionNames: readonly string[]): LinearRead {
  const body = record(payload)
  const organizationId = id(body.organizationId) ?? null
  const timestampMs = typeof body.webhookTimestamp === 'number' ? body.webhookTimestamp : Number.NaN
  const data = record(body.data)
  const actor = record(body.actor)
  const action = body.action
  const type = body.type
  if (!organizationId) {
    return { organizationId, timestampMs, events: [] }
  }
  const out: IngressEvent[] = []
  // Written by an app, not a person: still an event for rules, never a bot conversation's message.
  const byApp = Boolean(data.botActor) || (typeof actor.type === 'string' && actor.type !== 'user') || isAppUser(actor.email)
  if (type === 'Issue') {
    const actorId = id(actor.id) ?? id(data.creatorId)
    if (!actorId) {
      return { organizationId, timestampMs, events: [] }
    }
    const issue = { ...data, team: record(data.team) }
    const text = quoted(linearMentionsAsHandles([data.title, data.description].filter((part) => typeof part === 'string' && part).join('\n\n')))
    const updatedFrom = record(body.updatedFrom)
    const push = (event: string) => out.push(issueEvent(event, organizationId, deliveryId, issue, actorId, label(actor.name), text, link(body.url)))
    if (action === 'create') {
      push('issue_created')
      if (data.assigneeId) push('assigned')
      if (mentionNames.length > 0 && mentions(text, mentionNames)) {
        const mentioned = issueEvent('mentioned', organizationId, deliveryId, issue, actorId, label(actor.name), text, link(body.url))
        const issueId = id(data.id)
        out.push(byApp ? mentioned : withMessage(mentioned, issueId ? issueKey(issueId) : deliveryId, organizationId, issueId, text, true))
      }
    } else if (action === 'update') {
      if ('stateId' in updatedFrom) push('issue_moved')
      if ('assigneeId' in updatedFrom && data.assigneeId) push('assigned')
    }
  } else if (type === 'Comment' && action === 'create') {
    const actorId = id(actor.id) ?? id(data.userId)
    const text = quoted(linearMentionsAsHandles(data.body))
    const issue = record(data.issue)
    const issueId = id(issue.id) ?? id(data.issueId)
    if (actorId && issueId) {
      const mentioned = mentionNames.length > 0 && mentions(text, mentionNames)
      const event = issueEvent(mentioned ? 'mentioned' : 'comment', organizationId, deliveryId, { ...issue, id: issueId, team: record(issue.team) }, actorId, label(actor.name ?? record(data.user).name), text, link(body.url))
      // A comment that mentions no one may still continue a bot's conversation on its issue (BAD-1893).
      const commentId = id(data.id)
      if (!byApp) {
        out.push({ ...withMessage(event, commentId ? commentKey(commentId) : deliveryId, organizationId, issueId, text, mentioned), ...(mentioned ? {} : { conversationOnly: true as const }) })
      } else if (mentioned) {
        out.push(event)
      }
    }
  } else if (type === 'AgentSessionEvent') {
    return readAgentSession(deliveryId, body, organizationId, timestampMs)
  }
  // The email Linear verified for the actor names them on a Request access ask (BAD-1896).
  const email = typeof actor.email === 'string' && actor.email.length <= 254 ? actor.email : undefined
  return { organizationId, timestampMs, events: email ? out.map((event) => ({ ...event, actorDetail: email })) : out }
}

/**
 * An agent session event as a bot message on its issue: who asked (the session's creator, or the
 * prompt's writer), and what they wrote. Only a bot conversation takes it: the Comment or Issue
 * webhook of the same message matches automation rules.
 */
function readAgentSession(deliveryId: string, body: Record<string, unknown>, organizationId: string, timestampMs: number): LinearRead {
  const session = record(body.agentSession)
  const sessionId = id(session.id)
  const action = body.action === 'created' || body.action === 'prompted' ? body.action : null
  if (!sessionId || !action) {
    return { organizationId, timestampMs, events: [] }
  }
  const issue = record(session.issue)
  const issueId = id(issue.id) ?? id(session.issueId) ?? null
  const read: LinearRead = { organizationId, timestampMs, events: [], session: { id: sessionId, action, issueId } }
  const activity = record(body.agentActivity)
  const content = record(activity.content)
  // A press of Stop in Linear is a prompt with the stop signal, not words for the bot.
  if (!issueId || (action === 'prompted' && activity.signal === 'stop')) {
    return read
  }
  const comment = record(session.comment)
  const who = record(action === 'created' ? session.creator : activity.user)
  const actorId = id(who.id) ?? id(action === 'created' ? session.creatorId : activity.userId)
  const raw = action === 'created'
    ? (typeof comment.body === 'string' ? comment.body : [issue.title, issue.description].filter((part) => typeof part === 'string' && part).join('\n\n'))
    : (content.body ?? activity.body)
  const text = quoted(linearMentionsAsHandles(raw))
  const commentId = action === 'created' ? id(comment.id) ?? id(session.commentId) : id(activity.sourceCommentId)
  if (!actorId || !text || isAppUser(who.email)) {
    return read
  }
  const key = commentId ? commentKey(commentId) : action === 'created' ? issueKey(issueId) : deliveryId
  const url = link(session.url) ?? link(issue.url)
  const event = issueEvent('mentioned', organizationId, deliveryId, { ...issue, id: issueId, team: record(issue.team) }, actorId, label(who.name), text, url)
  const message = withMessage(event, key, organizationId, issueId, text, action === 'created')
  const email = typeof who.email === 'string' && who.email.length <= 254 ? who.email : undefined
  read.events.push({ ...message, conversationOnly: true, ...(email ? { actorDetail: email } : {}) })
  return read
}

// An app user (an OAuth app installed with actor=app, this connector's own included) is a Linear
// user whose email is on this domain; its comments are not a person's words.
const APP_USER_EMAIL = '@oauthapp.linear.app'
export function isAppUser(email: unknown): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith(APP_USER_EMAIL)
}

function withMessage(event: IngressEvent, messageKey: string, organizationId: string, issueId: string | undefined, text: string | undefined, mentioned: boolean): IngressEvent {
  if (!issueId || !text) {
    return event
  }
  const message: SourceMessage = {
    key: messageKey,
    text,
    mentioned,
    target: { source: 'linear', organizationId, issueId },
    place: { kind: 'issue', id: event.quote.subject ?? issueId }
  }
  return { ...event, message }
}

function issueEvent(
  event: string,
  organizationId: string,
  deliveryId: string,
  issue: Record<string, unknown> & { team: Record<string, unknown> },
  actorId: string,
  actor: string | undefined,
  text: string | undefined,
  url: string | undefined
): IngressEvent {
  const issueId = id(issue.id) ?? 'unknown'
  const teamId = id(issue.teamId) ?? id(issue.team.id)
  const projectId = id(issue.projectId)
  const subject = label(issue.identifier)
  return {
    source: 'linear',
    workspaceId: organizationId,
    match: defined({
      source: 'linear' as const,
      event,
      actorId,
      in: label(issue.team.key) ?? '',
      inRef: teamId ? `linear:${organizationId}:team:${teamId}` : undefined,
      subject,
      subjectRef: `linear:${organizationId}:${issueId}`,
      projectRef: projectId ? `linear:${organizationId}:project:${projectId}` : undefined,
      text
    }),
    quote: defined({
      key: `${deliveryId}:${event}`.slice(0, 256),
      actorId,
      subject,
      occurredAt: Date.now(),
      actor,
      place: label(issue.team.name) ?? label(issue.team.key),
      url,
      text
    }),
    conversationId: `${organizationId}:${issueId}`.slice(0, 128),
    // BAD-1917: a Linear webhook does not say whether a team is private, so only the teams a person
    // was shown on their connect trip count as theirs.
    ...(teamId ? { container: { id: teamId, open: false } } : {})
  }
}
