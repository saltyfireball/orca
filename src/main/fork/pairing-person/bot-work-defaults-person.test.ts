// BAD-2197: `orca bot set --all-bots` saves how every bot works for a person in their own terminal,
// with or without a window, and holds an agent's. Through the real CLI handler, the runtime socket
// with the owner's token, the RPC admission, the real methods and a real profile store.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FORK_BOT_SET_HANDLERS } from '../../../cli/fork/bot-set-handlers'
import { RuntimeClient } from '../../../cli/runtime/client'
import { PAIRING_AGENT_ENV_MARKERS } from '#shared/fork/pairing-person'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { CLIENT_UI_METHODS } from '../../runtime/rpc/methods/client-state/client-ui'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import { forkMarkHeadlessSettingsHost } from '../settings-cli/settings-cli-headless'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

let rpcDir: string
let store: Store
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-work-person-'))
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-bot-work-person-rpc-'))
  store = createStore()
  server = new OrcaRuntimeRpcServer({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
    runtime: new OrcaRuntimeService(store as never),
    methods: [...STATUS_METHODS, ...FORK_SETTINGS_METHODS, ...CLIENT_UI_METHODS],
    userDataPath: rpcDir,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  forkMarkHeadlessSettingsHost(false)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  await closeTestStores()
  rmSync(rpcDir, { recursive: true, force: true })
  rmSync(testState.dir, { recursive: true, force: true })
})

const client = () => new RuntimeClient(rpcDir, 10_000, null, null)

const setAllBots = (choices: Record<string, string>) =>
  FORK_BOT_SET_HANDLERS['bot set']({
    client: client(),
    flags: new Map<string, string | boolean>([['all-bots', true], ...Object.entries(choices)]),
    cwd: rpcDir,
    json: true
  })

async function readBack() {
  const { result } = await client().call<{ values: Record<string, unknown> }>(
    'fork.settings.get',
    {}
  )
  return [result.values.botCodeWork, result.values.botQuestions]
}

/** A host with a window writes through its settings:set handler and can ask; one without does neither. */
function openWindow(answer: boolean): PairingPersonAsk[] {
  const asks: PairingPersonAsk[] = []
  forkCaptureSettingsSet(async (_event, update) => {
    store.updateSettings(update, { notifyListeners: true })
    return store.getSettings()
  })
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return answer
  })
  return asks
}

describe('orca bot set --all-bots by who asks (BAD-2197)', () => {
  it("saves a person's answer on a host with no window", async () => {
    forkMarkHeadlessSettingsHost()
    await setAllBots({ 'code-work': 'workers' })
    expect(await readBack()).toEqual(['workers', undefined])
    await setAllBots({ 'code-work': 'self', questions: 'needs-you' })
    expect(await readBack()).toEqual(['self', 'needs-you'])
  })

  it("saves a person's answer on a host with a window, and asks nothing", async () => {
    const asks = openWindow(false)
    await setAllBots({ 'code-work': 'workers', questions: 'chat' })
    expect(await readBack()).toEqual(['workers', 'chat'])
    expect(asks).toEqual([])
  })

  it('refuses an agent on a host with no window, by the command and by settings.update', async () => {
    forkMarkHeadlessSettingsHost()
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(setAllBots({ 'code-work': 'workers' })).rejects.toThrow(
      /owner-only setting .* needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked\. This host has no Orca window/
    )
    // With no marker either: the RPC called by hand is an agent's whatever its shell says.
    vi.stubEnv('CODEX_THREAD_ID', '')
    await expect(client().call('settings.update', { botCodeWork: 'workers' })).rejects.toThrow(
      /needs a person, and the orca CLI on this host, calling the settings RPC directly asked/
    )
    expect(await readBack()).toEqual([undefined, undefined])
  })

  it("holds an agent's until the person answers", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const refused = openWindow(false)
    await expect(setAllBots({ questions: 'needs-you' })).rejects.toThrow(/needs a person/)
    expect(refused.map((ask) => ask.detail)).toEqual(['Settings: botQuestions.'])
    expect(await readBack()).toEqual([undefined, undefined])

    openWindow(true)
    await setAllBots({ questions: 'needs-you' })
    expect(await readBack()).toEqual([undefined, 'needs-you'])
  })
})
