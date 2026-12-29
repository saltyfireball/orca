// BAD-1479: `orca bot set --pause|--resume` from an agent's shell waits for a person, before the
// pause drops the bot's unread requests or the resume releases its held mail. Through the real CLI
// handler, the runtime socket with the host's owner token, the RPC admission and bots.update; the
// bot store and the two mail effects are in memory.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'
import { FORK_BOT_PROFILE_METHODS } from '../../runtime/rpc/methods/fork/fork-bot-profile'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_BOT_SET_HANDLERS } from '../../../cli/fork/bot-set-handlers'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import type { Bot } from '../../../shared/bot-types'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

const effects = vi.hoisted(() => ({ dropped: [] as string[], released: [] as string[] }))
vi.mock('../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome', async (orig) => ({
  ...(await orig<object>()),
  dropUnreadBotRequests: async (_runtime: unknown, botId: string) => {
    effects.dropped.push(botId)
    return 0
  }
}))
vi.mock('../../bots/chats/bot-paused-mail', async (orig) => ({
  ...(await orig<object>()),
  releaseHeldBotMail: (_runtime: unknown, bot: { id: string }) => {
    effects.released.push(bot.id)
  }
}))

// The real bots.update; a bots.list that reads only the bots (the real one reads the whole host).
const UPDATE = BOT_METHODS.find((method) => method.name === 'bots.update')!
const LISTED = defineMethod({
  name: 'bots.list',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: () => ({ bots, botsEnabled: true })
})

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let bots: Bot[]

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-bot-pause-person-'))
  runtime = new OrcaRuntimeService()
  bots = [
    makeTestBot({ id: 'bot-harbor', name: 'Harbor', paused: true }),
    makeTestBot({ id: 'bot-lantern', name: 'Lantern', paused: false })
  ]
  vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(() => bots)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the unread count is its only reader.
  vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue({
    botRequestOutcomes: { listUnreadBotRequests: () => [] }
  } as never)
  vi.spyOn(runtime.parts.bots.records, 'update').mockImplementation(async (botId, edit) => {
    // Only `paused` is under test. Upstream v1.4.296's bots.update passes an updater function.
    const current = bots.find((bot) => bot.id === botId)!
    const paused = (typeof edit === 'function' ? edit(current) : edit)?.paused
    bots = bots.map((bot) => (bot.id === botId && paused !== undefined ? { ...bot, paused } : bot))
    return bots.find((bot) => bot.id === botId)!
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, LISTED, UPDATE, ...FORK_BOT_PROFILE_METHODS],
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  effects.dropped.length = 0
  effects.released.length = 0
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const botSet = (bot: string, flag: 'resume' | 'pause') =>
  FORK_BOT_SET_HANDLERS['bot set']({
    client: new RuntimeClient(userDataPath, 10_000, null, null),
    flags: new Map<string, string | boolean>([
      ['bot', bot],
      [flag, true],
      ['yes', true]
    ]),
    cwd: userDataPath,
    json: true
  })
const paused = (id: string) => bots.find((bot) => bot.id === id)?.paused

describe('orca bot set --resume needs a person when an agent asks (BAD-1479)', () => {
  it('refuses an agent with no window to ask in: the bot stays paused and its mail held', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(botSet('Harbor', 'resume')).rejects.toThrow(
      /resuming a paused bot needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked\. This host has no Orca window/
    )
    expect(paused('bot-harbor')).toBe(true)
    expect(effects.released).toEqual([])
  })

  it('resumes after the person allows it, and at once from a person’s own terminal', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    let answer = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return answer
    })
    await expect(botSet('Harbor', 'resume')).rejects.toThrow(/did not allow it/)
    expect(paused('bot-harbor')).toBe(true)
    expect(effects.released).toEqual([])

    answer = true
    await botSet('Harbor', 'resume')
    expect(asks.at(-1)).toEqual({
      action: 'bot-resume',
      askedBy: 'an agent (its shell has CLAUDECODE set)',
      detail: 'Bot: Harbor.'
    })
    expect(paused('bot-harbor')).toBe(false)
    expect(effects.released).toEqual(['bot-harbor'])

    vi.stubEnv('CLAUDECODE', '')
    bots = bots.map((bot) => ({ ...bot, paused: true }))
    await botSet('Harbor', 'resume')
    expect(asks).toHaveLength(2)
    expect(paused('bot-harbor')).toBe(false)
  })
})

describe('orca bot set --pause needs a person when an agent asks (BAD-1479)', () => {
  it('refuses an agent before any unread request is dropped; a person pauses at once', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(botSet('Lantern', 'pause')).rejects.toThrow(
      /pausing a bot, which drops its unread requests needs a person/
    )
    expect(paused('bot-lantern')).toBe(false)
    expect(effects.dropped).toEqual([])

    vi.stubEnv('CODEX_THREAD_ID', '')
    await botSet('Lantern', 'pause')
    expect(paused('bot-lantern')).toBe(true)
    expect(effects.dropped).toEqual(['bot-lantern'])
  })
})

describe('bots.update from the window and a phone (BAD-1479)', () => {
  it('pauses and resumes at once, with no question', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const dispatcher = new RpcDispatcher({ runtime, methods: [UPDATE] })
    for (const options of [
      { caller: { kind: 'desktop' } as const },
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' } as const,
        clientKind: 'mobile' as const
      }
    ]) {
      for (const value of [true, false]) {
        const response = await dispatcher.dispatch(
          {
            id: '1',
            authToken: 'owner',
            method: 'bots.update',
            params: { botId: 'bot-lantern', updates: { paused: value } }
          },
          options
        )
        expect(response.ok, `${options.caller.kind} ${value}`).toBe(true)
        expect(paused('bot-lantern')).toBe(value)
      }
    }
    expect(confirm).not.toHaveBeenCalled()
  })
})
