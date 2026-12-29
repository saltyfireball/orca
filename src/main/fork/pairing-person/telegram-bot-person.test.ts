// BAD-1734: upstream's bots.telegram methods, which no orca command calls, wait for a person when the
// orca CLI calls them (an agent speaking the RPC by hand, on this host or over a device's pairing);
// the app's window, a paired window and a phone go at once. Through the runtime socket with the
// owner's token, the RPC admission and the real bots.telegram methods; the Telegram host is a stand-in
// that only counts how often a method reached it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { BOT_TELEGRAM_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-telegram'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { FORK_TELEGRAM_BOT_METHODS } from './telegram-bot-person'

// A made-up pasted token: it must never reach the question.
const PASTED = ['900100', `TEST_ONLY_made_up_${'c'.repeat(20)}`].join(':')

const CALLS: [string, unknown][] = [
  ['bots.telegram.state', undefined],
  ['bots.telegram.startPairing', { botId: 'bot-a' }],
  ['bots.telegram.pollPairing', { pairingId: 'pairing-a' }],
  ['bots.telegram.cancelPairing', { pairingId: 'pairing-a' }],
  ['bots.telegram.clearWebhookAndConnect', { pairingId: 'pairing-a' }],
  ['bots.telegram.connectToken', { botId: 'bot-a', token: PASTED }],
  ['bots.telegram.claimState', { telegramBotId: '900100' }],
  ['bots.telegram.checkPrivacy', { telegramBotId: '900100' }],
  ['bots.telegram.retry', { telegramBotId: '900100' }],
  ['bots.telegram.people', { telegramBotId: '900100', query: '' }],
  ['bots.telegram.disconnect', { botId: 'bot-a', telegramBotId: '900100' }],
  ['bots.telegram.exportDiagnostics', { telegramBotId: '900100' }]
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let reached: string[]

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-telegram-bot-person-'))
  runtime = new OrcaRuntimeService()
  reached = []
  // No Telegram host on this test runtime: each method that reaches it is counted, then told off.
  // State starts the host only if it is configured; every other method boots it.
  runtime.parts.bots.telegramHostLifecycle = {
    ensureStarted: async (options?: { ifConfigured?: boolean }) => {
      if (!options?.ifConfigured) {
        reached.push('host')
      }
      return { status: 'off' } as const
    },
    startIfConfigured: async () => null,
    recoverWith: async () => ({ status: 'off' }) as const,
    credentialFilePath: () => ''
  }
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...BOT_TELEGRAM_METHODS],
    userDataPath: rpcDir,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
  await server.stop()
  rmSync(rpcDir, { recursive: true, force: true })
})

const cliCall = (method: string, params: unknown) =>
  new RuntimeClient(rpcDir, 10_000, null, null).call(method, params)

const dispatch = (
  method: string,
  params: unknown,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) =>
  new RpcDispatcher({ runtime, methods: BOT_TELEGRAM_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe("an agent's bots.telegram call needs a person (BAD-1734)", () => {
  it('holds every bots.telegram method upstream defines', () => {
    expect(BOT_TELEGRAM_METHODS.map((m) => m.name).sort()).toEqual(
      Object.keys(FORK_TELEGRAM_BOT_METHODS).sort()
    )
    expect(CALLS.map(([name]) => name).sort()).toEqual(
      Object.keys(FORK_TELEGRAM_BOT_METHODS).sort()
    )
  })

  it('refuses the orca CLI on a host with no window, and reaches no Telegram host', async () => {
    for (const [method, params] of CALLS) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /a bot's Telegram connection .* needs a person, and the orca CLI on this host, calling the bots\.telegram RPC directly asked\. This host has no Orca window/
      )
    }
    expect(reached).toEqual([])
  })

  it('asks in the app per method, names the bot and not the token, and goes only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    for (const [method, params] of CALLS) {
      await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
    }
    expect(reached).toEqual([])
    expect(asks).toHaveLength(CALLS.length)
    expect(asks.every((ask) => ask.action === 'telegram-bot')).toBe(true)
    expect(asks.map((ask) => ask.detail)).toContain(
      'Disconnect a Telegram bot from an Orca bot (Orca bot bot-a, Telegram bot 900100).'
    )
    expect(asks.map((ask) => ask.detail)).toContain(
      'Connect a Telegram bot to an Orca bot with a pasted token (Orca bot bot-a).'
    )
    expect(JSON.stringify(asks)).not.toContain('TEST_ONLY_made_up')
    allow = true
    for (const [method, params] of CALLS) {
      // Allowed, the call reaches upstream's handler, which says Telegram is off on this host.
      await expect(cliCall(method, params), method).resolves.toMatchObject({
        result: { ok: false, error: 'telegram_off' }
      })
    }
    // Every method but state boots the Telegram host (state reads the switch first).
    expect(reached).toHaveLength(CALLS.length - 1)
  })

  it("refuses a paired computer's orca CLI", async () => {
    for (const [method, params] of CALLS) {
      const response = await dispatch(method, params, {
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
      })
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(/the orca CLI on a paired computer/)
    }
    expect(reached).toEqual([])
  })

  it('lets the Orca window, a paired window and a phone go at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'desktop' } },
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    ] as const) {
      for (const [method, params] of CALLS) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${options.caller.kind}`).toBe(true)
      }
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(reached).toHaveLength(3 * (CALLS.length - 1))
  })
})
