// BAD-2051: the real connector.act handler, its local chat-app path through the real adapter
// registry, the real Pause all switch in a temporary data folder and the real person gate. An agent
// acts in Telegram or Lark only as the bot whose chat the dispatcher verified; a paired computer's
// write waits for a person; Pause all refuses a write from all but the person's window and phone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { registerLocalChatActions } from '../../local-connectors/chat-actions'
import type { LocalConnectorSource } from '../../local-connectors/admission'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'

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
    deps: {
      store: {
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

const runtime = {
  bots: { enabled: () => true, assertEnabled: () => {}, list: () => [WREN, FINCH] },
  lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
  getExternalConversationSeam: () => null,
  getOrchestrationDb: () => {
    throw new Error('no orchestration db in this test')
  }
}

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
