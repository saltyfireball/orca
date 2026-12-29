// BAD-2051: the real connector.act handler, its local chat-app path through the real adapter
// registry, the real Pause all switch in a temporary data folder and the real person gate. An agent
// acts in Telegram or Lark only as the bot whose chat the dispatcher verified; a paired computer's
// write waits for a person; Pause all refuses a write from all but the person's window and phone.
// BAD-2075: the same through the cloud path for Slack, Linear and GitHub, over the real action
// sender and a stand-in cloud that records what reaches it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { registerLocalChatActions } from '../../local-connectors/chat-actions'
import type { LocalConnectorSource } from '../../local-connectors/admission'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { telegramConversationExternalId } from '../../telegram/telegram-addressing'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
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

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real connector.act handler.
const act = CONNECTOR_METHODS.find((m) => m.name === 'connector.act')!.handler as (
  params: unknown,
  context: unknown
) => Promise<unknown>

let asks: PairingPersonAsk[]
let sent: { source: string; verb: string; bot: string }[]
let unregister: (() => void)[]

const adapter = (source: LocalConnectorSource) => ({
  source,
  places: async () => [],
  capabilities: async () => null,
  act: async (input: { verb: string }, context: { bot: { name: string } }) => {
    sent.push({ source, verb: input.verb, bot: context.bot.name })
    return { ok: true as const, result: {} }
  }
})

beforeEach(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'orca-connector-act-caller-'))
  resetForkPauseAllCacheForTests()
  asks = []
  sent = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter contract's used members.
  unregister = (['telegram', 'lark'] as const).map((s) =>
    registerLocalChatActions(adapter(s) as never)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads getConversation.
  setStructuredAgentSessionHost({
    publishedWork: () => null,
    deps: {
      store: {
        connectorReplies: () => null,
        listConversations: () => [],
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
  unregister.forEach((drop) => drop())
  rmSync(state.dir, { recursive: true, force: true })
})

const runtime = withFlatParts({
  bots: { enabled: () => true, assertEnabled: () => {}, list: () => [WREN, FINCH] },
  lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
  getExternalConversationSeam: () => null,
  getOrchestrationDb: () => {
    throw new Error('no orchestration db in this test')
  }
})

async function call(
  source: 'telegram' | 'lark',
  sessionId: string,
  context: Record<string, unknown>,
  verb = 'post'
) {
  try {
    return await act(
      { sessionId, source, verb, args: { text: 'Deploy is done.' } },
      {
        runtime,
        ...context
      }
    )
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) }
  }
}

const agentIn = (sessionId: string) => ({
  caller: { kind: 'local-cli' },
  orchestrationCaller: { sessionId }
})
const paired = {
  caller: { kind: 'paired-device', deviceId: 'desk-1', agent: true },
  pairedDeviceId: 'desk-1'
}

describe.each(['telegram', 'lark'] as const)(
  'connector.act on %s acts only as the caller bot (BAD-2051)',
  (source) => {
    it("lets an agent act as its own chat's bot", async () => {
      expect(await call(source, WREN_CHAT, agentIn(WREN_CHAT))).toMatchObject({ ok: true })
      expect(sent).toEqual([{ source, verb: 'post', bot: 'Wren' }])
    })

    it("refuses another bot's session id, and a chat of no bot", async () => {
      // The session id in the params is the caller's word; the verified one decides.
      expect(await call(source, FINCH_CHAT, agentIn(WREN_CHAT))).toEqual({
        refused: expect.stringContaining("This chat is bot Wren's, not bot Finch's")
      })
      expect(await call(source, FINCH_CHAT, agentIn(WREN_CHAT), 'read')).toEqual({
        refused: expect.stringContaining('not bot Finch')
      })
      expect(await call(source, WREN_CHAT, agentIn(PLAIN_CHAT))).toEqual({
        refused: expect.stringContaining('This caller is no chat of bot Wren')
      })
      expect(sent).toEqual([])
    })

    it("a paired computer's post waits for a person", async () => {
      expect(await call(source, WREN_CHAT, paired)).toEqual({
        refused: expect.stringContaining('needs a person')
      })
      expect(sent).toEqual([])
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return true
      })
      expect(await call(source, WREN_CHAT, paired)).toMatchObject({ ok: true })
      expect(asks.map((ask) => ask.action)).toEqual(['bot-chat-act'])
      expect(asks[0]!.detail).toContain('bot Wren')
      expect(sent).toEqual([{ source, verb: 'post', bot: 'Wren' }])
    })

    it('Pause all refuses a post, its own bot included; a read and the window still go', async () => {
      await writeForkPauseAll(true, { by: 'test' })
      expect(await call(source, WREN_CHAT, agentIn(WREN_CHAT))).toEqual({
        refused: expect.stringMatching(/pause-all/)
      })
      expect(await call(source, WREN_CHAT, agentIn(WREN_CHAT), 'edit')).toEqual({
        refused: expect.stringMatching(/pause-all/)
      })
      expect(sent).toEqual([])
      expect(await call(source, WREN_CHAT, agentIn(WREN_CHAT), 'read')).toMatchObject({ ok: true })
      expect(await call(source, FINCH_CHAT, { caller: { kind: 'desktop' } })).toMatchObject({
        ok: true
      })
      expect(sent).toEqual([
        { source, verb: 'read', bot: 'Wren' },
        { source, verb: 'post', bot: 'Finch' }
      ])
    })
  }
)

const CLOUD = {
  slack: { ref: 'slack:T1:C1', source: 'slack', app: 'Slack' },
  linear: { ref: 'linear:org-1:ENG-1', app: 'Linear' },
  github: { ref: 'octo/site#12', app: 'GitHub' }
} as const

describe.each(['slack', 'linear', 'github'] as const)(
  'connector.act on %s through the cloud acts only as the caller bot (BAD-2075)',
  (name) => {
    const { app, ...place } = CLOUD[name]
    let reached: { verb: string; bot: string }[]

    beforeEach(() => {
      reached = []
    })

    const cloud = {
      cloudFeatures: () => new Set(['actions', 'actions.source', 'slack.tools']),
      status: () => 'ok',
      isIdle: () => false,
      call: async (_path: string, body: { verb: string; botId: string }) => {
        reached.push({ verb: body.verb, bot: body.botId })
        return { ok: true, value: { ok: true, result: {} } }
      }
    }

    async function cloudCall(
      sessionId: string,
      context: Record<string, unknown>,
      verb = 'post',
      args: Record<string, unknown> = verb === 'post' ? { text: 'Deploy is done.' } : {}
    ) {
      try {
        return await act(
          { sessionId, ...place, verb, args },
          { runtime: withFlatParts({ ...runtime, getConnectorCloud: () => cloud }), ...context }
        )
      } catch (error) {
        return { refused: error instanceof Error ? error.message : String(error) }
      }
    }

    it("lets an agent act as its own chat's bot and refuses another bot's session id", async () => {
      expect(await cloudCall(WREN_CHAT, agentIn(WREN_CHAT))).toMatchObject({ ok: true })
      expect(await cloudCall(FINCH_CHAT, agentIn(WREN_CHAT))).toEqual({
        refused: `Refused: an agent acts in ${app} only as its own bot. This chat is bot Wren's, not bot Finch's. Nothing was sent.`
      })
      expect(await cloudCall(WREN_CHAT, agentIn(PLAIN_CHAT))).toEqual({
        refused: expect.stringContaining('This caller is no chat of bot Wren')
      })
      expect(reached).toEqual([{ verb: 'post', bot: WREN.id }])
    })

    it("a paired computer's write waits for a person; its read goes", async () => {
      expect(await cloudCall(WREN_CHAT, paired)).toEqual({
        refused: expect.stringContaining('needs a person')
      })
      expect(await cloudCall(WREN_CHAT, paired, 'read')).toMatchObject({ ok: true })
      expect(reached).toEqual([{ verb: 'read', bot: WREN.id }])
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return true
      })
      expect(await cloudCall(WREN_CHAT, paired)).toMatchObject({ ok: true })
      expect(asks.map((ask) => ask.detail)).toEqual([`${app} post as bot Wren (bot-wren).`])
      expect(reached).toHaveLength(2)
    })

    it('Pause all refuses a write; a read and the window still go', async () => {
      await writeForkPauseAll(true, { by: 'test' })
      for (const verb of ['post', 'edit', 'delete', 'react']) {
        expect(await cloudCall(WREN_CHAT, agentIn(WREN_CHAT), verb)).toEqual({
          refused: expect.stringMatching(/pause-all/)
        })
      }
      expect(reached).toEqual([])
      expect(await cloudCall(WREN_CHAT, agentIn(WREN_CHAT), 'read')).toMatchObject({ ok: true })
      expect(await cloudCall(FINCH_CHAT, { caller: { kind: 'desktop' } })).toMatchObject({
        ok: true
      })
      expect(reached).toEqual([
        { verb: 'read', bot: WREN.id },
        { verb: 'post', bot: FINCH.id }
      ])
    })

    it.runIf(name === 'slack')(
      'reads a verb by what it does: joining a channel or cancelling a post is a write',
      async () => {
        await writeForkPauseAll(true, { by: 'test' })
        const own = agentIn(WREN_CHAT)
        expect(await cloudCall(WREN_CHAT, own, 'check')).toMatchObject({ ok: true })
        expect(await cloudCall(WREN_CHAT, own, 'scheduled')).toMatchObject({ ok: true })
        for (const [verb, args] of [
          ['check', { join: true }],
          ['scheduled', { cancel: 'Q1' }]
        ] as const) {
          expect(await cloudCall(WREN_CHAT, own, verb, args)).toEqual({
            refused: expect.stringMatching(/pause-all/)
          })
        }
        expect(reached.map((call) => call.verb)).toEqual(['check', 'scheduled'])
      }
    )
  }
)

// BAD-2084: the plain text reply, connector.reply, by the chat's session id or its pane key.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real connector.reply handler.
const reply = CONNECTOR_METHODS.find((m) => m.name === 'connector.reply')!.handler as typeof act

describe.each(['slack', 'linear', 'github', 'telegram'] as const)(
  'connector.reply on %s posts only as the caller bot (BAD-2084)',
  (source) => {
    let posted: string[]

    beforeEach(() => {
      posted = []
    })

    async function replyFrom(
      chat: { sessionId: string } | { paneKey: string },
      context: Record<string, unknown>,
      bot: typeof WREN | null = FINCH
    ) {
      const externalId =
        source === 'telegram'
          ? telegramConversationExternalId({ telegramBotId: '4242', chatId: 1, kind: 'dm' })
          : 'T1:C1:1712.1:UBOT'
      const target = {
        key: { source, externalId },
        turnId: 2,
        place: 'the thread',
        worktreeId: bot ? folderWorkspaceKey(bot.folderWorkspaceId) : 'repo-1::/work/site',
        ...(bot ? { bot: { kind: 'bot', botId: bot.id } } : {})
      }
      const cloud = {
        cloudFeatures: () => new Set<string>(),
        reply: async (body: { text: string }) => {
          posted.push(body.text)
          return { ok: true, value: { status: 'posted' } }
        }
      }
      try {
        return await reply(
          { ...chat, replyId: 'reply-1', text: 'Deploy is done.' },
          {
            runtime: withFlatParts({
              ...runtime,
              getConnectorCloud: () => cloud,
              getExternalConversationSeam: () => ({ replyTarget: () => target })
            }),
            ...context
          }
        )
      } catch (error) {
        return { refused: error instanceof Error ? error.message : String(error) }
      }
    }

    it("refuses another bot's chat, named by its session id or its pane key", async () => {
      for (const chat of [{ sessionId: FINCH_CHAT }, { paneKey: chatPaneKey(FINCH_CHAT) }]) {
        expect(await replyFrom(chat, agentIn(WREN_CHAT))).toEqual({
          refused: expect.stringContaining("This chat is bot Wren's, not bot Finch's")
        })
        expect(await replyFrom(chat, agentIn(PLAIN_CHAT))).toEqual({
          refused: expect.stringContaining('This caller is no chat of bot Finch')
        })
      }
      expect(posted).toEqual([])
    })

    // This host's own delivery queues through a journal this test has none of; the refusal is before it.
    const cloudIt = it.skipIf(source === 'telegram')

    cloudIt("a paired computer's reply waits for a person; a window's goes", async () => {
      const chat = { sessionId: FINCH_CHAT }
      expect(await replyFrom(chat, paired)).toEqual({
        refused: expect.stringContaining('needs a person')
      })
      expect(posted).toEqual([])
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return true
      })
      expect(await replyFrom(chat, paired)).toMatchObject({ status: 'posted' })
      expect(asks.map((ask) => ask.action)).toEqual(['bot-chat-act'])
      expect(await replyFrom(chat, { caller: { kind: 'desktop' } })).toMatchObject({
        status: 'posted'
      })
      expect(asks).toHaveLength(1)
    })

    cloudIt(
      "under Pause all the bot's own reply still goes, another bot's is still refused",
      async () => {
        await writeForkPauseAll(true, { by: 'test' })
        const chat = { sessionId: FINCH_CHAT }
        expect(await replyFrom(chat, agentIn(FINCH_CHAT))).toMatchObject({ status: 'posted' })
        expect(await replyFrom(chat, agentIn(WREN_CHAT))).toEqual({
          refused: expect.stringContaining("not bot Finch's")
        })
        expect(posted).toHaveLength(1)
      }
    )

    cloudIt('leaves the reply of an agent that is no bot as it was', async () => {
      const chat = { paneKey: 'tab-1:leaf-1' }
      expect(await replyFrom(chat, { caller: { kind: 'local-cli' } }, null)).toMatchObject({
        status: 'posted'
      })
    })
  }
)
