// Linear webhooks (Issue and Comment) as source events.
import type { IngressEvent, SourceMessage } from '../events'
import { mentions } from '../events'
import { defined, id, label, link, quoted, record } from './shape'

export type LinearRead = { organizationId: string | null; timestampMs: number; events: IngressEvent[] }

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
        out.push(withMessage(mentioned, deliveryId, organizationId, id(data.id), text, true))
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
      out.push({ ...withMessage(event, deliveryId, organizationId, issueId, text, mentioned), ...(mentioned ? {} : { conversationOnly: true as const }) })
    }
  }
  // The email Linear verified for the actor names them on a Request access ask (BAD-1896).
  const email = typeof actor.email === 'string' && actor.email.length <= 254 ? actor.email : undefined
  return { organizationId, timestampMs, events: email ? out.map((event) => ({ ...event, actorDetail: email })) : out }
}

function withMessage(event: IngressEvent, deliveryId: string, organizationId: string, issueId: string | undefined, text: string | undefined, mentioned: boolean): IngressEvent {
  if (!issueId || !text) {
    return event
  }
  const message: SourceMessage = {
    key: deliveryId,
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
    conversationId: `${organizationId}:${issueId}`.slice(0, 128)
  }
}
