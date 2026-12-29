// BAD-2196: every way a bot's words leave this computer for a connector cloud, with a key in them.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import {
  CONNECTOR_REPLIES_OUTBOX_FEATURE,
  type ConnectorEvent
} from '#shared/connectors/connector-cloud-contract'
import {
  postConnectorBotMessage,
  postConnectorReply
} from '../../connector-cloud/connector-replies'
import type { ConnectorTransport } from '../../connector-cloud/connector-machine'
import { ConnectorTurnEndFile } from '../../connector-cloud/connector-turn-outbox-file'
import { ConnectorTurnEvents } from '../../connector-cloud/connector-turn-events'

// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')
const GONE = '[GitHub token removed]'
const conversation = { source: 'github' as const, externalId: `1:2:${KEY}` }

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).toReversed()) {
    await clean()
  }
})

function turnEvents(rows: JournalConnectorReplyRow[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cloud-mask-'))
  const posts: { text: string; answerDeliveryId?: string }[] = []
  const events = new ConnectorTurnEvents(dir, 'ada', undefined, {
    journal: () => ({
      read: async () => rows,
      readOwed: async (_account, after) => (after === null ? rows : []),
      fillOutcomes: async () => false,
      sent: async () => {}
    }),
    onOwed: () => {},
    onRepliesSettled: () => {},
    post: async (body) => (posts.push(body), { ok: true, value: {} }),
    hostName: () => 'desk'
  })
  cleanups.push(async () => {
    events.clear()
    await ConnectorTurnEvents.settled()
    rmSync(dir, { recursive: true, force: true })
  })
  return { events, posts }
}

const ended: Extract<ConnectorEvent, { kind: 'turn-ended' }> = {
  kind: 'turn-ended',
  conversation,
  paneKey: 'chat:1',
  turnId: 7,
  at: 8,
  stopReason: 'success',
  lastAssistantMessage: `The log says ${KEY}.`,
  answerDeliveryId: 'delivery-1'
}

const row: JournalConnectorReplyRow = {
  account: 'ada',
  deliveryId: 'd1',
  conversation,
  sessionId: 'chat-1',
  epoch: 'e',
  messageId: 'm1',
  queued: false,
  fill: { outcome: 'answered', answerDeliveryId: 'd1', prose: `Found ${KEY}`, filledAt: 1 }
}

it('takes a key out of a short answer, and leaves the ids it is matched by', () => {
  const { events } = turnEvents()
  events.useCloudFeatures(new Set(['answers.long']))
  events.observe({ ...ended, worktreeId: 'w1', stopReason: 'success' })
  expect(events.next(1)?.batch).toEqual([
    { ...ended, lastAssistantMessage: `The log says ${GONE}.` }
  ])
})

it('takes a key out of an answer saved to disk before the update', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cloud-mask-saved-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  new ConnectorTurnEndFile(join(dir, 'connector-turn-outbox.json'), 'ada').save([ended])
  await ConnectorTurnEndFile.settled()
  const events = new ConnectorTurnEvents(dir, 'ada')
  expect(events.next(1)?.batch).toEqual([
    { ...ended, lastAssistantMessage: `The log says ${GONE}.` }
  ])
  events.clear()
  await ConnectorTurnEvents.settled()
})

it('takes a key out of a saved reply, as an event and through the older replies route', async () => {
  const outbox = turnEvents([row])
  outbox.events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
  outbox.events.useReplyFlush(() => {})
  await outbox.events.drainReplies()
  expect(outbox.events.next(1)?.batch).toMatchObject([
    {
      kind: 'reply',
      conversation,
      deliveryIds: ['d1'],
      answerDeliveryId: 'd1',
      prose: `Found ${GONE}`
    }
  ])

  const older = turnEvents([row])
  older.events.useCloudFeatures(new Set())
  older.events.useReplyFlush(() => {})
  await older.events.drainReplies()
  expect(older.posts).toMatchObject([
    { conversation, answerDeliveryId: 'd1', text: `Found ${GONE}` }
  ])
})

it("takes a key out of a reply an agent sends, its review notes and a bot's own post", async () => {
  const sent: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call is read.
  const transport = {
    call: async (_path: string, body: unknown) => (sent.push(body), { ok: true, value: {} })
  } as unknown as ConnectorTransport
  const signal = new AbortController().signal
  await postConnectorReply(
    transport,
    {
      replyId: KEY,
      conversation,
      turnId: 7,
      text: `Found ${KEY}`,
      review: { comments: [{ path: 'a.ts', line: 3, body: `Remove ${KEY}` }] }
    },
    signal,
    Math.random
  )
  await postConnectorBotMessage(
    transport,
    'bot-1',
    { postId: 'p1', issue: 'SMP-1', text: KEY },
    signal
  )
  expect(sent).toMatchObject([
    {
      replyId: KEY,
      conversation,
      text: `Found ${GONE}`,
      review: { comments: [{ path: 'a.ts', line: 3, body: `Remove ${GONE}` }] }
    },
    { postId: 'p1', issue: 'SMP-1', text: GONE }
  ])
})
