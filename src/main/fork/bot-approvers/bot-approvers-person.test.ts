// BAD-1868: `orca bot set --approvers everyone` from an agent's shell waits for a person; back to the
// owner alone needs no one; the window saves at once. Through the real CLI handler, the runtime
// socket, the RPC admission and bots.update; the bot store is in memory.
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
import { applyBotUpdates } from '../../../shared/rpc-contract/bots-params'
import type { Bot } from '../../../shared/bot-types'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'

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
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-bot-approvers-'))
  runtime = new OrcaRuntimeService()
  bots = [makeTestBot({ id: 'bot-lantern', name: 'Lantern' })]
  vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(() => bots)
  vi.spyOn(runtime.parts.bots.records, 'update').mockImplementation(async (botId, edit) => {
    const current = bots.find((bot) => bot.id === botId)!
    const updates = typeof edit === 'function' ? edit(current) : edit
    bots = bots.map((bot) => (bot.id === botId && updates ? applyBotUpdates(bot, updates) : bot))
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
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const botSet = (approvers: string) =>
  FORK_BOT_SET_HANDLERS['bot set']({
    client: new RuntimeClient(userDataPath, 10_000, null, null),
    flags: new Map<string, string | boolean>([
      ['bot', 'Lantern'],
      ['approvers', approvers]
    ]),
    cwd: userDataPath,
    json: true
  })
const approvers = () => bots[0].forkApprovers

describe('who approves a bot from chat apps (BAD-1868)', () => {
  it('an agent widening it waits for a person; narrowing it does not', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    let answer = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return answer
    })
    await expect(botSet('everyone')).rejects.toThrow(/did not allow it/)
    expect(approvers()).toBeUndefined()

    answer = true
    await botSet('everyone')
    expect(asks.at(-1)).toMatchObject({ action: 'bot-approvers' })
    expect(asks.at(-1)?.detail).toContain('Bot: Lantern.')
    expect(approvers()).toBe('askers')

    await botSet('owner')
    expect(asks).toHaveLength(2)
    expect(approvers()).toBe('owner')
  })

  it('refuses an agent with no window to ask in', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(botSet('everyone')).rejects.toThrow(/needs a person/)
    expect(approvers()).toBeUndefined()
  })

  it('a person saves at once, from their shell and from the window', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await botSet('everyone')
    expect(approvers()).toBe('askers')
    const response = await new RpcDispatcher({ runtime, methods: [UPDATE] }).dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'bots.update',
        params: { botId: 'bot-lantern', updates: { forkApprovers: 'owner' } }
      },
      { caller: { kind: 'desktop' } }
    )
    expect(response.ok).toBe(true)
    expect(approvers()).toBe('owner')
    expect(confirm).not.toHaveBeenCalled()
  })
})
