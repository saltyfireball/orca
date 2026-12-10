// BAD-1671: `orca babysit` resets a pull request's rounds and `orca babysit stop` takes its row off,
// so on a pull request whose babysit stopped at its round limit (its row is in the Decision inbox)
// an agent's call waits for a person, as an agent's inbox answer does since BAD-1626. Through the
// real CLI handlers, the runtime socket with the host's owner token, the RPC admission, the
// fork.prBabysit methods and the live babysit service over its state file in a temporary folder.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_PR_BABYSIT_RPC_METHODS } from '../../runtime/rpc/methods/fork/fork-pr-babysit'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_BABYSIT_HANDLERS } from '../../../cli/fork/babysit-handlers'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import type { PrBabysitEntry } from '../../../shared/fork/pr-babysit'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { listForkPrBabysit } from './pr-babysit-hooks'
import { PR_BABYSIT_STATE_FILE_NAME } from './pr-babysit-state'

// Each test uses its own pull requests: the live service reads the state file once per process.
const stuck = (n: number): PrBabysitEntry => ({
  prKey: `github.com/acme/widgets#${n}`,
  source: 'cli',
  chatId: `chat-${n}`,
  rounds: 3,
  phase: 'stuck',
  reason: 'cap',
  detail: '',
  lastEvent: null,
  headSha: null,
  fixSentAt: null,
  stuckSince: 1000,
  updatedAt: Date.now()
})
const STUCK = [1, 2, 3, 4, 5, 6, 7, 8]
const WATCHING = 20

let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeAll(async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-babysit-person-'))
  const entries = Object.fromEntries(STUCK.map((n) => [stuck(n).prKey, stuck(n)]))
  const watching = {
    ...stuck(WATCHING),
    phase: 'watching',
    reason: null,
    rounds: 1
  }
  entries[watching.prKey] = watching as PrBabysitEntry
  writeFileSync(
    join(paths.userData, PR_BABYSIT_STATE_FILE_NAME),
    JSON.stringify({ version: 1, entries })
  )
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...FORK_PR_BABYSIT_RPC_METHODS],
    userDataPath: paths.userData,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
})

afterAll(async () => {
  await server.stop()
  rmSync(paths.userData, { recursive: true, force: true })
  paths.userData = ''
})

beforeEach(() => {
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const cli = (pr: string) => ({
  client: new RuntimeClient(paths.userData, 10_000, null, null),
  flags: new Map<string, string | boolean>([['pr', pr]]),
  cwd: paths.userData,
  json: true
})
const start = (n: number) => FORK_BABYSIT_HANDLERS.babysit!(cli(`acme/widgets#${n}`))
const stop = (n: number) => FORK_BABYSIT_HANDLERS['babysit stop']!(cli(`acme/widgets#${n}`))

async function entry(n: number): Promise<PrBabysitEntry | undefined> {
  const list = await listForkPrBabysit()
  return list.entries.find((row) => row.prKey === `github.com/acme/widgets#${n}`)
}

async function expectStillStuck(n: number): Promise<void> {
  expect(await entry(n)).toMatchObject({
    phase: 'stuck',
    rounds: 3,
    stuckSince: 1000
  })
}

describe('orca babysit on a stuck pull request needs a person (BAD-1671)', () => {
  it("refuses an agent's start and stop with no window, and changes nothing", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    await expect(start(1)).rejects.toThrow(
      /a Decision inbox row .* needs a person, and an agent \(its shell has CLAUDECODE set\) asked/
    )
    await expect(stop(1)).rejects.toThrow(/needs a person/)
    await expectStillStuck(1)
  })

  it('asks with the pull request, and starts over or stops once the person allows it', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return asks.length > 2
    })
    await expect(start(2)).rejects.toThrow(/needs a person/)
    await expect(stop(2)).rejects.toThrow(/needs a person/)
    await expectStillStuck(2)
    await start(2)
    expect(await entry(2)).toMatchObject({
      phase: 'watching',
      rounds: 0,
      stuckSince: null
    })
    await stop(3)
    expect(await entry(3)).toMatchObject({ phase: 'stopped' })
    expect(asks.map((ask) => ask.action)).toEqual(Array(4).fill('inbox-source'))
    expect(asks[0]!.detail).toContain('github.com/acme/widgets#2')
    expect(asks[0]!.detail).toContain('orca babysit)')
    expect(asks[3]!.detail).toContain('orca babysit stop)')
  })

  it("starts over and stops at once from a person's own terminal", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await start(4)
    expect(await entry(4)).toMatchObject({ phase: 'watching', rounds: 0 })
    await stop(5)
    expect(await entry(5)).toMatchObject({ phase: 'stopped' })
    expect(confirm).not.toHaveBeenCalled()
  })

  it('starts over and stops at once from the window and a phone', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: FORK_PR_BABYSIT_RPC_METHODS
    })
    const window = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'fork.prBabysit.start',
        params: { pr: 'acme/widgets#6' }
      },
      { caller: { kind: 'desktop' } }
    )
    expect(window.ok).toBe(true)
    expect(await entry(6)).toMatchObject({ phase: 'watching', rounds: 0 })
    const phone = await dispatcher.dispatch(
      {
        id: '2',
        authToken: 'owner',
        method: 'fork.prBabysit.stop',
        params: { pr: 'acme/widgets#7' }
      },
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' },
        clientKind: 'mobile'
      }
    )
    expect(phone.ok).toBe(true)
    expect(await entry(7)).toMatchObject({ phase: 'stopped' })
    expect(confirm).not.toHaveBeenCalled()
  })

  it('lets an agent babysit a pull request with no stuck entry, and stop it, at once', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await start(30)
    expect(await entry(30)).toMatchObject({ phase: 'watching', rounds: 0 })
    await start(WATCHING)
    expect(await entry(WATCHING)).toMatchObject({
      phase: 'watching',
      rounds: 0
    })
    await stop(30)
    expect(await entry(30)).toMatchObject({ phase: 'stopped' })
    expect(confirm).not.toHaveBeenCalled()
  })

  it("refuses a paired computer's agent CLI on a stuck pull request", async () => {
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: FORK_PR_BABYSIT_RPC_METHODS
    })
    const response = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'fork.prBabysit.start',
        params: { pr: 'acme/widgets#8', callerAgentMarker: 'CLAUDECODE' }
      },
      { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } }
    )
    expect(response.ok).toBe(false)
    expect(JSON.stringify(response)).toMatch(/needs a person/)
    await expectStillStuck(8)
  })
})
