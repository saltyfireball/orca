// BAD-1824 (FORK.md "Owner-only actions"): a paired client that shows no person's claim is an
// agent at the owner's controls too, not only at the by-hand holds (BAD-1781). Over a real paired
// socket (the runtime RPC server, the pairing offer, the E2EE request connection and the RPC
// admission that resolves the caller), a client with no agent marker asks the owner here or is
// refused with no window, whether it sends the orca CLI's claim or no claim at all; the person's
// paired window and a phone go at once. Only the services behind the methods are spies.
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/cli-agent-caller-capability'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { RuntimeCapability } from '../../../shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeRequestConnection } from '../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { FORK_PAUSE_ALL_METHODS } from '../../runtime/rpc/methods/fork/fork-pause-all'
// fork.commandGuards.* come with the agent guards' methods.
import { FORK_AGENT_GUARDS_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-guards'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { FORK_DEVICE_APPROVAL_METHODS } from '../../runtime/rpc/methods/fork/fork-device-approval'
import { FORK_SERVER_UPDATE_METHODS } from '../../runtime/rpc/methods/fork/fork-server-update'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

const done = vi.hoisted(() => ({ acts: [] as string[] }))

vi.mock('../pause-all/pause-all-fleet', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setPauseAllEverywhere: async () => {
    done.acts.push('resume-all')
    return { state: { engaged: false }, hosts: [] }
  }
}))
vi.mock('../command-guards/command-guards-live', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkCommandGuardSetAllow: () => {
    done.acts.push('guard-allow')
    return { rule: 'rule-a', allowed: true }
  }
}))
vi.mock('../agent-guards/agent-guards-service', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkAgentGuardSetCap: async (id: string) => {
    done.acts.push('spend-cap')
    return { id, scope: 'chat', capUsd: 9000, spentUsd: 0 }
  }
}))
vi.mock('../device-approval/device-approval-service', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  approveForkDevice: async () => {
    done.acts.push('approve-device')
    return { name: 'Sample laptop' }
  },
  denyForkDevice: async () => {
    done.acts.push('deny-device')
    return { name: 'Sample laptop' }
  },
  revokeForkDevice: async () => {
    done.acts.push('revoke-device')
    return { name: 'Sample laptop' }
  }
}))
vi.mock('../server-update/server-update-live', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  liveForkServerUpdater: () => ({
    apply: async () => {
      done.acts.push('server-update')
      return { started: true }
    }
  })
}))

/** One call per owner action family, each with no agent marker, as the card names them. */
const OWNER_ACTIONS: [string, string, Record<string, unknown>][] = [
  ['resume-all', 'fork.pauseAll.set', { engaged: false }],
  ['guard-allow', 'fork.commandGuards.allow', { rule: 'rule-a', allowed: true }],
  ['spend-cap', 'fork.guards.cap', { id: 'chat-1', usd: 9000 }],
  ['settings', 'fork.settings.update', { set: { forkPauseAllPairedServers: false } }],
  ['approve-device', 'fork.devices.approve', { target: 'device-9' }],
  ['deny-device', 'fork.devices.deny', { target: 'device-9' }],
  ['revoke-device', 'fork.devices.revoke', { target: 'device-9' }],
  ['server-update', 'fork.serverUpdate.apply', { version: '1.2.3' }]
]

const METHODS = [
  ...FORK_PAUSE_ALL_METHODS,
  ...FORK_AGENT_GUARDS_METHODS,
  ...FORK_SETTINGS_METHODS,
  ...FORK_DEVICE_APPROVAL_METHODS,
  ...FORK_SERVER_UPDATE_METHODS
]

type Reply = { ok: boolean; error?: { message?: string } }
type Call = (method: string, params: Record<string, unknown>) => Promise<Reply>

let directory: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let connections: RemoteRuntimeRequestConnection[]
let settingsWrites: Record<string, unknown>[]

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-unclaimed-paired-'))
  done.acts = []
  settingsWrites = []
  connections = []
  forkCaptureSettingsSet(async (_event, update) => {
    settingsWrites.push(update)
    done.acts.push('settings')
    return update as never
  })
  runtime = new OrcaRuntimeService(
    createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  )
  server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: directory,
    enableWebSocket: true,
    wsPort: 0,
    methods: METHODS
  })
  await server.start()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  for (const client of connections) {
    client.close()
  }
  await server.stop()
  await closeTestStores()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

/** A client on the paired computer, holding the pairing and sending these claims. */
function paired(capabilities: readonly RuntimeCapability[]): Call {
  const offer = server.createPairingOffer({ address: '127.0.0.1', name: 'Paired computer' })
  const pairing = offer.available && parsePairingCode(offer.pairingUrl)
  if (!pairing) {
    throw new Error('Test pairing unavailable')
  }
  const client = new RemoteRuntimeRequestConnection(
    pairedRuntimeConnectionFromOffer(pairing),
    capabilities
  )
  connections.push(client)
  return (method, params) => client.request(method, params, 10_000) as Promise<Reply>
}

const UNCLAIMED: [string, readonly RuntimeCapability[]][] = [
  ["the orca CLI's claim and no marker", [CLI_AGENT_CALLER_CLIENT_CAPABILITY]],
  ['no claim at all', []]
]

describe('owner actions from a paired client that shows no person (BAD-1824)', () => {
  it.each(UNCLAIMED)(
    'refuses %s on a host with no window, naming the paired window or phone, and changes nothing',
    async (_label, capabilities) => {
      const call = paired(capabilities)
      for (const [, method, params] of OWNER_ACTIONS) {
        const reply = await call(method, params)
        expect(reply.ok, method).toBe(false)
        expect(reply.error?.message, method).toMatch(
          /needs a person, and a paired computer's orca CLI or another client there that is not its Orca window \(it may be an agent\) asked\. This host has no Orca window to ask in\. Ask the user to do it in the Orca window of their paired computer or on their phone\./
        )
      }
      expect(done.acts).toEqual([])
      expect(settingsWrites).toEqual([])
    },
    60_000
  )

  it.each(UNCLAIMED)(
    'asks the person here for %s: Allow lets each action through, Deny changes nothing',
    async (_label, capabilities) => {
      const asks: PairingPersonAsk[] = []
      let answer = false
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return answer
      })
      const call = paired(capabilities)
      for (const [, method, params] of OWNER_ACTIONS) {
        const reply = await call(method, params)
        expect(reply.ok, method).toBe(false)
        expect(reply.error?.message, method).toMatch(
          /Ask the user to do it in the Orca window of their paired computer or on their phone, or to allow it when Orca asks\./
        )
      }
      expect(done.acts).toEqual([])
      expect(asks).toHaveLength(OWNER_ACTIONS.length)
      expect(asks.every((ask) => /paired computer's orca CLI/.test(ask.askedBy))).toBe(true)
      answer = true
      for (const [, method, params] of OWNER_ACTIONS) {
        const reply = await call(method, params)
        expect(reply, method).toMatchObject({ ok: true })
      }
      expect(done.acts).toEqual(OWNER_ACTIONS.map(([act]) => act))
      expect(asks).toHaveLength(OWNER_ACTIONS.length * 2)
    },
    60_000
  )

  it("lets the person's paired window and a phone act at once, asking nobody", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const window = paired(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
    for (const [, method, params] of OWNER_ACTIONS) {
      expect(await window(method, params), method).toMatchObject({ ok: true })
    }
    // The phone's identity comes from the same resolver the paired socket uses.
    const dispatcher = new RpcDispatcher({ runtime, methods: METHODS })
    for (const [, method, params] of OWNER_ACTIONS) {
      const reply = await dispatcher.dispatch(
        { id: method, authToken: 'owner', method, params },
        { pairedDeviceId: 'phone-1', clientKind: 'mobile' }
      )
      expect(reply, method).toMatchObject({ ok: true })
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(done.acts).toEqual([...OWNER_ACTIONS, ...OWNER_ACTIONS].map(([act]) => act))
  }, 60_000)
})

describe('a question ends with the call that asked it (BAD-2191)', () => {
  const [act, method, params] = OWNER_ACTIONS[0]!
  /** A caller on this host's socket or a paired computer's; `hangUp` is what its death does. */
  const CALLERS: Record<string, () => { hangUp: () => void }> = {
    'an orca command on this host': () => {
      const { transports, authToken } = readRuntimeMetadata(directory)!
      const socket = connect(transports[0]!.endpoint, () =>
        socket.write(`${JSON.stringify({ id: '1', authToken, method, params })}\n`)
      )
      return { hangUp: () => socket.destroy() }
    },
    'a paired computer': () => {
      void paired([])(method, params).catch(() => {})
      return { hangUp: () => connections.at(-1)!.close() }
    }
  }

  it.runIf(process.platform !== 'win32').each(Object.entries(CALLERS))(
    'closes the question of %s that went, and a late Allow changes nothing',
    async (_label, start) => {
      let allow: (yes: boolean) => void = () => {}
      let asked: AbortSignal | undefined
      setForkPairingPersonConfirm((_ask, signal) => {
        asked = signal
        return new Promise((resolve) => (allow = resolve))
      })
      const { hangUp } = start()
      await vi.waitFor(() => expect(asked).toBeDefined(), { timeout: 10_000 })
      expect(asked!.aborted).toBe(false)
      hangUp()
      await vi.waitFor(() => expect(asked!.aborted).toBe(true), { timeout: 5_000 })
      allow(true)
      // A caller that stays is asked and acts; the late Allow added nothing before it.
      setForkPairingPersonConfirm(async () => true)
      expect(await paired([])(method, params)).toMatchObject({ ok: true })
      expect(done.acts).toEqual([act])
    }
  )

  it('refuses an Allow pressed in the moment the caller went', async () => {
    const connection = new AbortController()
    setForkPairingPersonConfirm(async () => {
      queueMicrotask(() => connection.abort())
      return true
    })
    const reply = await new RpcDispatcher({ runtime, methods: METHODS }).dispatch(
      { id: '1', authToken: 'owner', method, params },
      {
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true },
        connectionSignal: connection.signal
      }
    )
    expect(reply).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('was gone before the answer') }
    })
    expect(done.acts).toEqual([])
  })
})
