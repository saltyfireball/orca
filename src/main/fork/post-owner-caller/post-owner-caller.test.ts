// BAD-1971: the real connector.postOwner handler and postToOwner over a real journal outbox, the real
// Pause all switch in a temporary data folder and the real person gate, by caller kind. An agent
// posts only as the bot whose chat the dispatcher verified; a paired computer waits for a person;
// Pause all refuses every caller but the person's window and phone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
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
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import Database from '../../sqlite/sync-database'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { withFlatParts } from '../flat-runtime.test-fixture'

const state = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.dir } }))

const WREN = { id: 'bot-wren', name: 'Wren', folderWorkspaceId: 'home-wren', agent: 'claude' }
const FINCH = { id: 'bot-finch', name: 'Finch', folderWorkspaceId: 'home-finch', agent: 'claude' }
const WREN_CHAT = '11111111-1111-4111-8111-111111111111'
const FINCH_CHAT = '22222222-2222-4222-8222-222222222222'
const PLAIN_CHAT = '33333333-3333-4333-8333-333333333333'
const HOMES: Record<string, string> = {
  [WREN_CHAT]: folderWorkspaceKey(WREN.folderWorkspaceId),
  [FINCH_CHAT]: folderWorkspaceKey(FINCH.folderWorkspaceId),
  [PLAIN_CHAT]: 'repo-1::/work/site'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real connector.postOwner handler.
const postOwner = CONNECTOR_METHODS.find((m) => m.name === 'connector.postOwner')!.handler as (
  params: unknown,
  context: unknown
) => Promise<unknown>

let db: Database
let asks: PairingPersonAsk[]

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'orca-post-owner-caller-'))
  resetForkPauseAllCacheForTests()
  asks = []
  db = new Database(join(state.dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  const journal = {
    read: async () => readJournalConnectorReplies(db),
    readOwed: async (account: never, after: never, limit: never) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async () => false,
    enqueueFilled: async (row: never) => enqueueFilledJournalConnectorReply(db, row),
    sent: async (keys: never) => sentJournalConnectorReplies(db, keys, 1_800_000_000_000)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads getConversation; postToOwner the outbox.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        connectorReplies: () => journal,
        getConversation: (id: string) =>
          HOMES[id] ? { location: { workspaceId: HOMES[id] } } : null
      }
    }
  } as never)
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  await writeForkPauseAll(false, { by: 'test' })
  resetForkPauseAllCacheForTests()
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(state.dir, { recursive: true, force: true })
})

const runtime = withFlatParts({
  bots: { enabled: () => true, assertEnabled: () => {}, list: () => [WREN, FINCH] },
  ensureStructuredAgentSessionHost: async () => {},
  telegramHost: {
    ownerPlace: async (botId: string) => ({
      source: 'telegram' as const,
      externalId: `telegram:860606:${botId === WREN.id ? 1 : 2}:dm`,
      label: 'your Telegram DM',
      lastUsedAt: 1
    }),
    repliesFilled: () => {}
  }
})

let seq = 0
async function post(
  botId: string | undefined,
  context: Record<string, unknown>,
  params: Record<string, unknown> = {}
) {
  seq += 1
  try {
    return await postOwner(
      { ...(botId ? { botId } : {}), ...params, postId: `p-${seq}`, text: 'Build is green.' },
      { runtime, ...context }
    )
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) }
  }
}

const agentIn = (sessionId: string) => ({
  caller: { kind: 'local-cli' },
  orchestrationCaller: { sessionId }
})
const posted = () => readJournalConnectorReplies(db).length

describe('connector.postOwner checks the caller is the bot it names (BAD-1971)', () => {
  it('lets an agent post as its own bot, named or not', async () => {
    expect(await post(WREN.id, agentIn(WREN_CHAT))).toMatchObject({ status: 'queued' })
    expect(await post(undefined, agentIn(WREN_CHAT), { callerSessionId: WREN_CHAT })).toMatchObject(
      { status: 'queued' }
    )
    expect(posted()).toBe(2)
  })

  it('refuses an agent posting as another bot, or from a chat of no bot', async () => {
    expect(await post(FINCH.id, agentIn(WREN_CHAT))).toEqual({
      refused: expect.stringContaining("This chat is bot Wren's, not bot Finch's")
    })
    // A claimed session id is the caller's word; the verified one decides.
    const claimed = await postOwner(
      { callerSessionId: FINCH_CHAT, postId: 'claim', text: 'x' },
      { runtime, ...agentIn(WREN_CHAT) }
    ).catch((error: Error) => ({ refused: error.message }))
    expect(claimed).toEqual({ refused: expect.stringContaining('not bot Finch') })
    expect(await post(WREN.id, agentIn(PLAIN_CHAT))).toEqual({
      refused: expect.stringContaining('This caller is no chat of bot Wren')
    })
    expect(posted()).toBe(0)
  })

  it("a paired computer's call waits for a person", async () => {
    const paired = {
      caller: { kind: 'paired-device', deviceId: 'desk-1', agent: true },
      pairedDeviceId: 'desk-1'
    }
    expect(await post(WREN.id, paired)).toEqual({
      refused: expect.stringContaining('needs a person')
    })
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    expect(await post(WREN.id, paired)).toMatchObject({ status: 'queued' })
    expect(asks.map((ask) => ask.action)).toEqual(['bot-post-owner'])
    expect(asks[0]!.detail).toContain('bot Wren')
    expect(posted()).toBe(1)
  })

  it('Pause all refuses the method for an agent, its own bot included; the window still posts', async () => {
    await writeForkPauseAll(true, { by: 'test' })
    expect(await post(WREN.id, agentIn(WREN_CHAT))).toEqual({
      refused: expect.stringMatching(/pause-all/)
    })
    expect(posted()).toBe(0)
    expect(await post(FINCH.id, { caller: { kind: 'desktop' } })).toMatchObject({
      status: 'queued'
    })
    expect(posted()).toBe(1)
  })
})
