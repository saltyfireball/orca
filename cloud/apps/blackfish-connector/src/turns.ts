// BAD-1896. Turn state: a host's turn events (event-messages.ts) are applied in its Durable Object
// once per batch, and what a source thread shows follows them: in Slack the asking message gets
// :eyes: when the bot picks it up and :white_check_mark: (or :x: for a failed turn) when it ends,
// with the team's posting token. An unlinked chat frees its thread, so the next mention there
// starts a new conversation.
// BAD-1934: this cloud does not list replies.outbox, so a machine sends a delivery's answer as the
// turn end's lastAssistantMessage. It is posted where the thread is (as the GitHub App, or with the
// workspace's posting token), once per conversation and turn, before the done reaction.
import { ConnectorEventsRequestSchema } from '../../../packages/connector-contract/src/event-messages'
import { z } from 'zod'
import type { HostIdentity } from './directory'
import { sourceUrl, type Env } from './env'
import type { TurnChange } from './host-queue'
import { noContent, refuse } from './http'
import { call, PostUnavailable, postOnce, postToken } from './posting'
import { threadOf } from './conversations'
import { ensureSchema } from './schema'

export const PICKUP_REACTION = 'eyes'
export const DONE_REACTION = 'white_check_mark'
export const FAILED_REACTION = 'x'

export async function takeTurnEvents(env: Env, host: HostIdentity, request: z.infer<typeof ConnectorEventsRequestSchema>): Promise<Response> {
  const stub = env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(host.hostId))
  const changes = await stub.takeEvents(request.helloRev, request.seq, request.events)
  if (changes === null) {
    return refuse(409, 'hello_required')
  }
  for (const change of changes) {
    await showChange(env, host, change)
  }
  return noContent()
}

async function showChange(env: Env, host: HostIdentity, change: TurnChange): Promise<void> {
  const { source, externalId } = change.conversation
  const thread = await threadOf(env.DB, source, externalId)
  if (!thread || thread.hostId !== host.hostId) {
    return
  }
  if (change.kind === 'unlinked') {
    await env.DB.prepare('DELETE FROM threads WHERE source = ? AND conversation_id = ? AND host_id = ?').bind(source, externalId, host.hostId).run()
    return
  }
  if (change.kind === 'answer') {
    try {
      await postOnce(env, host.hostId, `turn:${source}:${externalId}:${change.turnId}`, thread.target, change.text)
    } catch (error) {
      // The host's events are taken either way; the log says why the thread has no answer.
      if (!(error instanceof PostUnavailable)) throw error
      console.warn('[blackfish-connector] turn answer not posted', source, error.message)
    }
    return
  }
  if (thread.target.source !== 'slack') {
    return
  }
  await ensureSchema(env.DB)
  const asked = await env.DB.prepare('SELECT message_id FROM thread_asks WHERE source = ? AND conversation_id = ?').bind('slack', externalId).first<{ message_id: string }>()
  if (!asked) {
    return
  }
  const where = { teamId: thread.target.teamId, channel: thread.target.channel, ts: asked.message_id }
  try {
    if (change.kind === 'started') {
      await slackReaction(env, where, PICKUP_REACTION, 'add')
    } else {
      await slackReaction(env, where, PICKUP_REACTION, 'remove')
      await slackReaction(env, where, change.kind === 'ended' && change.failed ? FAILED_REACTION : DONE_REACTION, 'add')
    }
  } catch (error) {
    // A reaction is how the thread looks, never a reason to refuse the host's events.
    if (!(error instanceof PostUnavailable)) throw error
    console.warn('[blackfish-connector] turn reaction not shown', error.message)
  }
}

/** Adds or removes one reaction; Slack's already_reacted and no_reaction count as done. */
export async function slackReaction(env: Env, where: { teamId: string; channel: string; ts: string }, name: string, how: 'add' | 'remove'): Promise<void> {
  const token = await postToken(env, 'slack', where.teamId)
  const answer = await call(
    `${sourceUrl(env, 'slackApi')}/api/reactions.${how}`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel: where.channel, timestamp: where.ts, name })
    },
    z.object({ ok: z.boolean(), error: z.string().optional() })
  )
  if (!answer.ok && answer.error !== 'already_reacted' && answer.error !== 'no_reaction') {
    throw new PostUnavailable(`reactions.${how} answered ${answer.error ?? 'an error'}`)
  }
}
