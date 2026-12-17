// Slack Events API callbacks (app_mention, message, reaction_added) as source events.
import type { IngressEvent, SourceMessage } from '../events'
import { defined, id, label, quoted, record } from './shape'

export type SlackRead =
  | { kind: 'challenge'; challenge: string }
  | { kind: 'events'; teamId: string | null; eventId: string | null; events: IngressEvent[] }

export function readSlack(payload: unknown): SlackRead {
  const body = record(payload)
  if (body.type === 'url_verification' && typeof body.challenge === 'string') {
    return { kind: 'challenge', challenge: body.challenge.slice(0, 256) }
  }
  const teamId = id(body.team_id) ?? null
  const eventId = id(body.event_id) ?? null
  const event = record(body.event)
  if (body.type !== 'event_callback' || !teamId || !eventId) {
    return { kind: 'events', teamId, eventId, events: [] }
  }
  const actorId = id(event.user)
  // A bot's own messages (bot_id or a subtype) never start rules.
  if (!actorId || event.bot_id !== undefined || (event.type === 'message' && event.subtype !== undefined)) {
    return { kind: 'events', teamId, eventId, events: [] }
  }
  const out: IngressEvent[] = []
  if (event.type === 'app_mention' || event.type === 'message') {
    const channel = id(event.channel)
    const ts = id(event.ts)
    if (channel && ts) {
      const thread = id(event.thread_ts) ?? ts
      const read = slackEvent(event.type === 'app_mention' ? 'mentioned' : 'message', teamId, eventId, channel, thread, actorId, quoted(event.text), event.channel_type === 'channel')
      const text = quoted(event.text)
      if (text) {
        // Slack sends a mention twice (app_mention and message, with different event ids): both are
        // the one message channel:ts, which a bot conversation takes once (BAD-1893).
        const message: SourceMessage = {
          key: `${channel}:${ts}`,
          text,
          mentioned: event.type === 'app_mention',
          target: { source: 'slack', teamId, channel, threadTs: thread },
          place: { kind: slackPlaceKind(event.channel_type), id: channel }
        }
        read.message = message
      }
      out.push(read)
    }
  } else if (event.type === 'reaction_added') {
    const item = record(event.item)
    const channel = id(item.channel)
    const ts = id(item.ts)
    if (channel && ts) {
      const reacted = slackEvent('reaction', teamId, eventId, channel, ts, actorId, label(event.reaction), false)
      reacted.match.itemAuthorId = id(event.item_user)
      out.push(reacted)
    }
  }
  return { kind: 'events', teamId, eventId, events: out }
}

function slackPlaceKind(channelType: unknown): SourceMessage['place']['kind'] {
  switch (channelType) {
    case 'im':
      return 'direct_message'
    case 'mpim':
      return 'group_message'
    case 'channel':
      return 'public_channel'
    case 'group':
      return 'private_channel'
    default:
      return 'channel'
  }
}

// open: a public channel (channel_type 'channel'); a private one, a direct message and a reaction
// (which names no channel type) are checked against the channel's members (BAD-1917).
function slackEvent(event: string, teamId: string, eventId: string, channel: string, thread: string, actorId: string, text: string | undefined, open: boolean): IngressEvent {
  return {
    source: 'slack',
    workspaceId: teamId,
    match: defined({
      source: 'slack' as const,
      event,
      actorId,
      in: channel,
      inRef: `slack:${teamId}:${channel}`,
      subject: thread,
      subjectRef: `slack:${teamId}:${channel}:${thread}`,
      text
    }),
    quote: defined({
      key: `${teamId}:${eventId}:${event}`.slice(0, 256),
      actorId,
      subject: thread,
      occurredAt: Date.now(),
      text
    }),
    conversationId: `${teamId}:${channel}:${thread}`.slice(0, 128),
    container: { id: channel, open }
  }
}
