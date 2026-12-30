// BAD-1789: the iMessage connector's self-chat is not a person's channel. The real bridge over the real
// Messages reader and its state (a chat.db fixture), and for Pause all the real conversation seam
// and bot choice with the real switch in a temporary data folder. A message in the self-chat, which
// a process on this Mac produces with the Messages automation Orca holds, starts no turn and answers
// no prompt, and no prompt code is posted there; the owner writing to a dedicated account does. A
// dedicated message is refused while Pause all is engaged, and a self-chat message cannot lift a
// spend cap's pause (it starts no turn the guard could read as a person's). Faked: the agent chats a
// turn would open, and the Messages send (it records the text as Messages would).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => paths.userData }),
  hasAppEnvironment: () => true
}))
vi.mock('../../imessage/imessage-switch', () => ({ requireIMessageHost: () => {} }))

import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../../shared/bot-types'
import { readAgentGuardSettings } from '../../../shared/fork/agent-guards'
import { botConversations } from '../../bots/chats/bot-conversations'
import { DeliveryReceipts } from '../../external-conversations/external-conversation-delivery-receipts'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { quietSeamDeps } from '../../external-conversations/external-conversation-seam-deps.test-fixture'
import { createIMessageBridge, type BridgeDeps } from '../../imessage/imessage-bridge'
import { disconnect } from '../../imessage/imessage-state'
import { workerCommands } from '../../imessage/imessage-worker'
import { fixture, start } from '../../imessage/self-chat.test-fixture'
import {
  admit,
  installReplyMatrix,
  start as openJournal
} from '../../external-conversations/connector-reply-matrix.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { AgentGuardActPorts } from '../agent-guards/agent-guards-act'
import { AgentGuardEngine } from '../agent-guards/agent-guards-engine'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { forkIMessageConnectorHeld } from './imessage-self-chat-person'

const OWNER = 'owner@example.test'
const BOT = {
  id: 'scout',
  name: 'Scout',
  agent: 'claude' as const,
  members: [],
  paused: false,
  folderWorkspaceId: 'home-1'
}
const dbs: OrchestrationDb[] = []

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'imessage-person-'))
  resetForkPauseAllCacheForTests()
})
afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  rmSync(paths.userData, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** A connected bridge over the chat.db fixture: the self-chat, or the owner writing to a dedicated account. */
async function connected(
  dedicated: boolean,
  seam?: BridgeDeps['seam'],
  host: unknown = {},
  owes?: { journal: NonNullable<ReturnType<BridgeDeps['journal']>> }
) {
  const { reader, writer, add } = fixture()
  disconnect(reader.state, reader.connection, reader.target)
  const owner = dedicated ? OWNER : 'self@example.test'
  if (dedicated) {
    writer.exec(
      `UPDATE chat SET chat_identifier='${OWNER}',guid='dedicated'; UPDATE handle SET id='${OWNER}' WHERE ROWID=1`
    )
  }
  const setup = {
    ...reader.target,
    botId: BOT.id,
    address: owner,
    ...(dedicated ? { chatGuid: 'dedicated', dedicatedAccount: 'self@example.test' } : {})
  }
  let now = start
  const replies: string[] = []
  const call = workerCommands(
    reader.state,
    reader.path,
    async (_target, text) => {
      replies.push(text)
      add(text, 1, now)
    },
    () => now
  )
  const { binding } = await call({ kind: 'open', setup })
  if (!binding) {
    throw new Error('binding')
  }
  const turns: string[] = []
  const answers: string[] = []
  let emit: ConversationWatchListener = () => {}
  const fake: BridgeDeps['seam'] = {
    signal: new AbortController().signal,
    watch: (_, listener) => {
      emit = listener
      return () => {}
    },
    linkedChat: () => (owes ? { worktreeId: 'workspace', sessionId: 'chat-1' } : null),
    start: async (_, conversation, _id, input) => {
      turns.push(input.prompt)
      return { conversation, initial: { outcome: 'accepted' } }
    },
    send: async (_host, _key, _id, msg) => {
      turns.push(msg.text)
      return { outcome: 'accepted' }
    },
    answer: async (_host, _key, _prompt, answer) => {
      answers.push(String(answer))
      return { outcome: 'accepted' }
    },
    cancel: async () => ({ outcome: 'accepted' })
  }
  const bridge = createIMessageBridge(binding, {
    bot: () => BOT,
    call,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only the host's chat and bots.
    host: () => host as never,
    journal: () => owes?.journal ?? null,
    now: () => now,
    seam: seam ?? fake
  })
  const tick = (ms: number) => {
    now += ms
    return now
  }
  /** What the owner, or a process on this Mac, writes: in the self-chat Messages keeps both sides. */
  const write = (text: string) => {
    if (!dedicated) {
      add(text, 1, tick(3000))
    }
    add(text, 0, dedicated ? tick(3000) : now)
  }
  const emitAny = (event: unknown) => emit(event as never)
  return { bridge, write, turns, answers, replies, emit: emitAny, binding, reader }
}

describe('iMessage self-chat is not the person (BAD-1789)', () => {
  it('a self-chat message starts no turn, is consumed, and logs no body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await connected(false)
    r.write('deploy the release and approve it')
    await r.bridge.poll()
    await r.bridge.poll()
    expect(r.turns).toEqual([])
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).toContain('not taken as the owner')
    expect(logged).not.toContain('deploy the release')
  })

  it('the owner writing to a dedicated account still starts a turn', async () => {
    const r = await connected(true)
    r.write('what is on my list')
    await r.bridge.poll()
    expect(r.turns).toEqual(['what is on my list'])
  })

  it('packaged fork builds hold the connector off', () => {
    expect(forkIMessageConnectorHeld(true)).toBe(true)
    expect(forkIMessageConnectorHeld(false)).toBe(false)
  })
})

describe('iMessage self-chat and prompts (BAD-1789)', () => {
  installReplyMatrix()

  it('posts no prompt code to the self-chat and answers no prompt from it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rig = openJournal({ bot: true })
    const r = await connected(false, undefined, {}, { journal: rig.journal })
    // The chat owes this conversation a reply: a message the self-chat sent it is on record.
    r.write('status please')
    await r.bridge.poll()
    const request = r.reader.state.prepare('SELECT key FROM request LIMIT 1').get()?.key
    const conversation = {
      source: 'imessage' as const,
      externalId: `imessage:${r.binding.generation}`
    }
    admit(rig.db, 'm1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'status please' }],
      connectorDelivery: {
        conversation,
        deliveryId: String(request),
        account: conversation.externalId
      }
    })
    r.emit({
      kind: 'prompt',
      conversation,
      paneKey: 'chat',
      worktreeId: 'workspace',
      prompt: {
        kind: 'approval',
        promptId: 'p',
        tool: 'build',
        raisedBy: 'conversation',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
    await r.bridge.poll()
    const code = /Reply 1 (\w+)/.exec(r.replies[0] ?? '')?.[1] ?? 'A1B2C3'
    expect(r.replies).toEqual([])
    r.write(`1 ${code}`)
    await r.bridge.poll()
    expect(r.answers).toEqual([])
  })
})

describe('iMessage turns under Pause all (BAD-1789)', () => {
  function realSeam() {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const store: ExternalConversationLinkStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: vi.fn()
    }
    const seam = new ExternalConversationSeam(
      quietSeamDeps({
        store,
        receipts: new DeliveryReceipts(() => db),
        onWorkspaceRemoved: () => () => {},
        readHookRow: () => null,
        onAgentPaneChange: () => () => {}
      })
    )
    const ensureChat = vi.fn(async () => 'bot-chat-1')
    const startSession = vi.fn(async () => 'thread-chat-1')
    const host = {
      chat: { current: () => null, ensure: async () => null, onChanged: () => () => {} },
      bots: botConversations({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the choice reads only id, paused and the home.
        bots: { enabled: () => true, list: () => [BOT as unknown as Bot] },
        ensureChat,
        startSession,
        botWork: { pullRequests: async () => [] },
        launchOptions: () => ({})
      })
    }
    return { seam, host, ensureChat, startSession }
  }

  it('refuses the owner’s dedicated message while paused, opening no chat', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const s = realSeam()
    await writeForkPauseAll(true, { by: 'cli' })
    const r = await connected(true, s.seam, s.host)
    r.write('start the nightly job')
    await r.bridge.poll()
    expect(s.ensureChat).not.toHaveBeenCalled()
    expect(s.startSession).not.toHaveBeenCalled()
    r.bridge.stop()
    s.seam.dispose('connectors_disabled')
  })

  it('reaches a chat in the bot’s home when not paused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = realSeam()
    const r = await connected(true, s.seam, s.host)
    r.write('start the nightly job')
    await r.bridge.poll()
    expect(s.startSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: BOT.id }),
      expect.anything()
    )
    r.bridge.stop()
    s.seam.dispose('connectors_disabled')
  })
})

describe('iMessage turns and a spend cap (BAD-1789)', () => {
  /** The real guard engine with the bot's chat paused at its spend cap; a turn reads the journal. */
  async function cappedChat(journal: AgentJournalRenderItem[]) {
    // At rest when its spend is checked, in a turn once a message starts one.
    let inTurn = false
    const ports: AgentGuardActPorts = {
      chatInTurn: () => inTurn,
      chatTail: async () => journal,
      warnChat: vi.fn(async () => 'sent' as const),
      stopChat: vi.fn(async () => true),
      warnTerminal: vi.fn(async () => 'sent' as const),
      stopTerminal: vi.fn(async () => true),
      retryStopTerminal: vi.fn(async () => 'stopped' as const)
    }
    const engine = new AgentGuardEngine({
      ports,
      records: new Map(),
      save: async () => {},
      now: () => 1000,
      settings: () =>
        readAgentGuardSettings({
          forkAgentGuardSpendCapUsd: 1,
          forkAgentGuardSpendCapScope: 'all'
        }),
      spend: () => ({ totalUsd: 5, isWorker: false }),
      notify: () => {},
      changed: () => {},
      startedAt: 500
    })
    engine.noteMeta('chat-1', { kind: 'chat', agent: 'claude', title: 'Scout', worktreeId: 'wt' })
    await engine.onTurn('chat-1', 'end')
    inTurn = true
    return { engine }
  }

  /** The seam writes a connector turn's message as the connector delivery does: no agent sender. */
  function journalSeam(journal: AgentJournalRenderItem[]): BridgeDeps['seam'] {
    const record = (text: string) =>
      journal.push({
        itemId: `m${journal.length}`,
        revision: 1,
        sequence: journal.length + 1,
        observedAt: journal.length + 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
      })
    return {
      signal: new AbortController().signal,
      watch: () => () => {},
      linkedChat: () => null,
      start: async (_, conversation, _id, input) => {
        record(input.prompt)
        return { conversation, initial: { outcome: 'accepted' } }
      },
      send: async (_h, _k, _i, msg) => {
        record(msg.text)
        return { outcome: 'accepted' }
      },
      answer: async () => ({ outcome: 'accepted' }),
      cancel: async () => ({ outcome: 'accepted' })
    }
  }

  it('a self-chat message cannot lift the spend cap pause; the dedicated owner’s can', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const dedicated of [false, true]) {
      const journal: AgentJournalRenderItem[] = []
      const { engine } = await cappedChat(journal)
      expect(engine.isPaused('chat-1')).toBe(true)
      const r = await connected(dedicated, journalSeam(journal))
      r.write('carry on past the cap')
      await r.bridge.poll()
      if (journal.length) {
        await engine.onTurn('chat-1', 'start')
      }
      expect(engine.isPaused('chat-1')).toBe(!dedicated)
      r.bridge.stop()
    }
  })
})
