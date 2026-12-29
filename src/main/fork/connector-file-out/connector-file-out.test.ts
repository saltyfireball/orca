// BAD-1959: the real connector.reply handler, the real TelegramBridge and Bot API client against a
// fake Telegram server, and the real person gate. A file outside the chat's workspace (or reached
// through a symlink out of it) is not sent without a person; one inside is sent as before.
// BAD-2000: the real attachment store and its journal claims: a file in the attachments folder goes
// without a person only when the replying chat claims it; another chat's file waits for a person.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConnectorReply } from '../../../shared/rpc-contract/connectors/connector-params'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { ConnectorReplyJournal } from '../../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import {
  enqueueFilledJournalConnectorReply,
  sentJournalConnectorReplies
} from '../../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { claimAgentSessionAttachmentsInTransaction } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { mapRuntimeError } from '../../runtime/rpc/responses/rpc-response'
import Database from '../../sqlite/sync-database'
import { FakeTelegramServer } from '../../telegram/__tests__/fake-telegram-server'
import { telegramConversationExternalId } from '../../telegram/telegram-addressing'
import { TelegramBotApiClient } from '../../telegram/telegram-bot-api'
import { TelegramBridge } from '../../telegram/telegram-bridge'
import { TelegramStateStore } from '../../telegram/telegram-state-store'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { withFlatParts } from '../flat-runtime.test-fixture'

const SESSION_ID = '77777777-7777-4777-8777-777777777777'
const OTHER_SESSION_ID = '88888888-8888-4888-8888-888888888888'
const TG_BOT_ID = '851515'
const FAKE_TOKEN = `${TG_BOT_ID}:TEST_ONLY_plover_${'p'.repeat(20)}`
const BOT = { id: 'bot-plover', name: 'Plover', folderWorkspaceId: 'folder-plover' }
const PDF = '%PDF-1.4 sample'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real connector.reply handler.
const replyHandler = CONNECTOR_METHODS.find((m) => m.name === 'connector.reply')!.handler as (
  params: unknown,
  context: unknown
) => Promise<unknown>

describe('chat reply files stay in the workspace (BAD-1959)', () => {
  let dir: string
  let home: string
  let outside: string
  let attachments: string
  let store: AgentSessionAttachmentStore
  let db: Database
  let server: FakeTelegramServer
  let stateStore: TelegramStateStore
  let bridge: TelegramBridge
  let asks: PairingPersonAsk[]
  let seq = 0

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-file-out-'))
    home = join(dir, 'home')
    outside = join(dir, 'secrets')
    attachments = agentSessionAttachmentStoreRoot(dir)
    for (const folder of [home, outside, attachments]) {
      mkdirSync(folder)
    }
    asks = []
    db = new Database(join(dir, 'journal.db'))
    migrateJournalDomainSchema(db)
    const journal: ConnectorReplyJournal = {
      read: async () => readJournalConnectorReplies(db),
      readOwed: async (account, after, limit) =>
        readOwedJournalConnectorReplies(db, account, after, limit),
      fillOutcomes: async () => false,
      enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
      sent: async (keys) => sentJournalConnectorReplies(db, keys, 1_800_000_000_000)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply reads only connectorReplies().
    setStructuredAgentSessionHost({ deps: { store: { connectorReplies: () => journal } } } as never)
    store = new AgentSessionAttachmentStore(attachments, {
      hasSession: () => true,
      claimingSessions: async (uploadId) =>
        db
          .prepare('SELECT session_id FROM agent_session_attachment_claims WHERE upload_id=?')
          .all(uploadId)
          .map((row) => String(row.session_id))
    })
    setAgentSessionAttachmentStore(store)
    server = new FakeTelegramServer()
    await server.start()
    server.registerBot(FAKE_TOKEN, { id: Number(TG_BOT_ID), is_bot: true, first_name: 'Plover' })
    stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })
    bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sendFiles needs only the client.
      seam: () => null as unknown as ExternalConversationSeam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused host stub.
      host: () => ({}) as never,
      stateStore,
      getClient: (id) => (id === TG_BOT_ID ? client : null),
      listConnectedBotIds: () => [TG_BOT_ID],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot record.
      getBotForTelegramId: () => BOT as never,
      replyJournal: () => journal
    })
  })

  afterEach(async () => {
    setForkPairingPersonConfirm(null)
    setAgentSessionAttachmentStore(null)
    setStructuredAgentSessionHost(null)
    bridge.stopWatching()
    await stateStore.flush().catch(() => undefined)
    await server.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  async function send(paths: string[]) {
    seq += 1
    const externalId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 60010,
      kind: 'dm'
    })
    const runtime = withFlatParts({
      bots: { enabled: () => true, list: () => [BOT] },
      getExternalConversationSeam: () => ({
        replyTarget: () => ({
          key: { source: 'telegram' as const, externalId },
          turnId: 1,
          worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
          bot: { kind: 'bot', botId: BOT.id },
          place: 'the Telegram DM'
        })
      }),
      getConnectorCloud: () => null,
      listFolderWorkspaces: () => [{ id: BOT.folderWorkspaceId, folderPath: home }],
      telegramHost: { bridge, repliesFilled: () => void bridge.drainReplies(TG_BOT_ID) }
    })
    const params = ConnectorReply.parse({
      sessionId: SESSION_ID,
      replyId: `file-out-${seq}`,
      files: paths.map((path) => ({ path, name: basename(path) }))
    })
    // The orca CLI on this host, as `orca bot reply --file` calls it.
    const context = { runtime, caller: { kind: 'local-cli' } }
    try {
      return { ok: true as const, result: await replyHandler(params, context) }
    } catch (error: unknown) {
      return { ok: false as const, error: mapRuntimeError('r', { runtimeId: 'rt' }, error).error }
    }
  }

  /** A file a chat app sent `sessionId`'s chat: stored, then claimed by the message naming it. */
  async function received(name: string, sessionId: string): Promise<string> {
    const path = await store.storeFile(name, Buffer.from(PDF))
    claimAgentSessionAttachmentsInTransaction(db, {
      stateDirectory: dir,
      sessionId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claims read only kind and blocks.
      body: { kind: 'message', blocks: [{ type: 'text', text: `[file: ${path}]` }] } as never,
      required: true,
      now: 1_800_000_000_000
    })
    return path
  }

  const sentNames = () =>
    server.recordedCalls.filter((c) => c.method === 'sendDocument').map((c) => c.body._filename)

  it("sends a file inside the workspace or the chat's own attachment as before, with no question", async () => {
    writeFileSync(join(home, 'report.pdf'), PDF)
    const own = await received('received.pdf', SESSION_ID)
    const res = await send([join(home, 'report.pdf'), own])
    expect(res).toMatchObject({ ok: true, result: { status: 'posted', files: 2 } })
    expect(sentNames()).toEqual(['report.pdf', 'received.pdf'])
    expect(asks).toEqual([])
  })

  it("does not send another chat's attachment, or an unclaimed one, without a person (BAD-2000)", async () => {
    const theirs = await received('their-scan.pdf', OTHER_SESSION_ID)
    const loose = await store.storeFile('loose.pdf', Buffer.from(PDF))
    expect((await send([theirs])).ok).toBe(false)
    expect((await send([loose])).ok).toBe(false)
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    const res = await send([await received('mine.pdf', SESSION_ID), theirs])
    expect(res).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('needs a person') }
    })
    expect(asks).toHaveLength(1)
    expect(asks[0]!.detail).toContain(realpathSync(theirs))
    expect(asks[0]!.detail).not.toContain('mine.pdf')
    expect(sentNames()).toEqual([])
  })

  it("sends another chat's attachment after a person's yes", async () => {
    const theirs = await received('their-scan.pdf', OTHER_SESSION_ID)
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const res = await send([theirs])
    expect(res).toMatchObject({ ok: true, result: { status: 'posted', files: 1 } })
    expect(asks.map((ask) => ask.action)).toEqual(['connector-file-out'])
    expect(sentNames()).toEqual(['their-scan.pdf'])
  })

  it('does not send a file outside the workspace without a person', async () => {
    writeFileSync(join(home, 'report.pdf'), PDF)
    writeFileSync(join(outside, 'token.pdf'), PDF)
    const res = await send([join(home, 'report.pdf'), join(outside, 'token.pdf')])
    expect(res).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('needs a person') }
    })
    expect(server.recordedCalls.filter((c) => c.method !== 'getMe')).toEqual([])
  })

  it('refuses a symlink out of the workspace, and asks naming where it points', async () => {
    writeFileSync(join(outside, 'id_key.pdf'), PDF)
    symlinkSync(join(outside, 'id_key.pdf'), join(home, 'notes.pdf'))
    mkdirSync(join(home, 'nested'))
    symlinkSync(outside, join(home, 'nested', 'link'))
    expect((await send([join(home, 'notes.pdf')])).ok).toBe(false)
    expect((await send([join(home, 'nested', 'link', 'id_key.pdf')])).ok).toBe(false)
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    expect((await send([join(home, 'notes.pdf')])).ok).toBe(false)
    expect(asks).toHaveLength(1)
    expect(asks[0]).toMatchObject({ action: 'connector-file-out' })
    expect(asks[0]!.detail).toContain(realpathSync(join(outside, 'id_key.pdf')))
    expect(sentNames()).toEqual([])
  })

  it("sends a file outside the workspace after a person's yes, by its resolved path", async () => {
    writeFileSync(join(outside, 'picked.pdf'), PDF)
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const res = await send([join(outside, 'picked.pdf')])
    expect(res).toMatchObject({ ok: true, result: { status: 'posted', files: 1 } })
    expect(asks.map((ask) => ask.action)).toEqual(['connector-file-out'])
    expect(sentNames()).toEqual(['picked.pdf'])
  })

  it('a missing file still gets the send step\'s own "file not found"', async () => {
    const res = await send([join(home, 'gone.pdf')])
    expect(res).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('file not found') }
    })
  })
})
