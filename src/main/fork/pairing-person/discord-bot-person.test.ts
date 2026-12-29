// BAD-1742: upstream's bots.discord methods, which no orca command calls, wait for a person when the
// orca CLI calls them (an agent speaking the RPC by hand, on this host or over a device's pairing);
// the app's window, a paired window and a phone go at once. Through the runtime socket with the
// owner's token, the RPC admission and the real bots.discord methods; the connector cloud is a
// stand-in that only counts how often a method reached it (signed out, so nothing is sent).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { BOT_DISCORD_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-discord'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { FORK_DISCORD_BOT_METHODS } from './discord-bot-person'

const GUILD = '100000000000000001'
const USER = '200000000000000001'

const CALLS: [string, unknown][] = [
  ['bots.discord.state', undefined],
  ['bots.discord.install', undefined],
  ['bots.discord.guilds', undefined],
  ['bots.discord.join', { guildId: GUILD }],
  ['bots.discord.people', { guildId: GUILD, query: '' }],
  ['bots.discord.setDefaultBot', { botId: 'bot-a', guildId: GUILD }],
  ['bots.discord.disconnect', { guildId: GUILD }],
  ['bots.discord.unlink', { userId: USER }]
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let reached: string[]

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-discord-bot-person-'))
  runtime = new OrcaRuntimeService()
  reached = []
  vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
  // Signed out on this test runtime: each method that reaches the cloud is counted, then told off.
  vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockImplementation(() => {
    reached.push('cloud')
    return null
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...BOT_DISCORD_METHODS],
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
  new RpcDispatcher({ runtime, methods: BOT_DISCORD_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe("an agent's bots.discord call needs a person (BAD-1742)", () => {
  it('holds every bots.discord method upstream defines', () => {
    expect(BOT_DISCORD_METHODS.map((m) => m.name).sort()).toEqual(
      Object.keys(FORK_DISCORD_BOT_METHODS).sort()
    )
    expect(CALLS.map(([name]) => name).sort()).toEqual(Object.keys(FORK_DISCORD_BOT_METHODS).sort())
  })

  it('refuses the orca CLI on a host with no window, and reaches no cloud', async () => {
    for (const [method, params] of CALLS) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /a bot's Discord connection .* needs a person, and the orca CLI on this host, calling the bots\.discord RPC directly asked\. This host has no Orca window/
      )
    }
    expect(reached).toEqual([])
  })

  it('asks in the app per method, names the server and bot, and goes only after Allow', async () => {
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
    expect(asks.every((ask) => ask.action === 'discord-bot')).toBe(true)
    expect(asks.map((ask) => ask.detail)).toContain(
      `Disconnect Orca from a Discord server (Discord server ${GUILD}).`
    )
    expect(asks.map((ask) => ask.detail)).toContain(
      `Set the default Orca bot for Discord (Orca bot bot-a, Discord server ${GUILD}).`
    )
    allow = true
    for (const [method, params] of CALLS) {
      // Allowed, the call reaches upstream's handler, which says this host is signed out.
      await expect(cliCall(method, params), method).resolves.toMatchObject({
        result: { ok: false, error: 'signed_out' }
      })
    }
    expect(reached).toHaveLength(CALLS.length)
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
    expect(reached).toHaveLength(3 * CALLS.length)
  })
})
