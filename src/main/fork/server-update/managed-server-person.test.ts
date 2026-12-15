// BAD-1823: `orca environment update`, `rollback`, `recover`, `stop` and `forget` redeploy, stop or
// unlink a server this desktop deployed over SSH, ending its running chats and terminals. Asked by
// an agent they wait for a person and do nothing until then, as `orca servers update` does
// (BAD-1683). Through the real CLI handlers, the runtime socket with the host's owner token, the RPC
// admission and upstream's managedServer methods; only the desktop's server actions are recorded.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { MANAGED_SERVER_METHODS } from '../../runtime/rpc/methods/host-management/managed-server'
import {
  registerManagedServerActions,
  type ManagedServerActions
} from '../../runtime/hosts/management/managed-server-actions-registry'
import { RuntimeClient } from '../../../cli/runtime/client'
import { MANAGED_SERVER_HANDLERS } from '../../../cli/hosts/managed-server'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'

const SERVER = 'build-box'
const done: string[] = []
const environment = { name: SERVER }

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI prints only these fields.
const ACTIONS = {
  status: async () => ({ outcome: 'none' }),
  update: async (_s: string, force: boolean) => {
    done.push(`update${force ? ' force' : ''}`)
    return { outcome: 'updated', environment, activeVersion: '1.4.300' }
  },
  rollback: async () => {
    done.push('rollback')
    return { outcome: 'rolled-back', environment, activeVersion: '1.4.299' }
  },
  recover: async () => {
    done.push('recover')
    return { outcome: 'none' }
  },
  stop: async () => {
    done.push('stop')
    return { outcome: 'unlinked' }
  },
  cancelStop: async () => {
    done.push('cancel-stop')
    return { outcome: 'none' }
  },
  forget: async () => {
    done.push('forget')
    return { outcome: 'forgotten', sshTargetId: 'target-1' }
  },
  forgetRedundant: async () => ({ outcome: 'forgotten' })
} as unknown as ManagedServerActions

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-managed-server-person-'))
  registerManagedServerActions(ACTIONS)
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...MANAGED_SERVER_METHODS],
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
  done.length = 0
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  registerManagedServerActions(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const run = (command: string, flags: [string, string | boolean][] = []) =>
  MANAGED_SERVER_HANDLERS[`environment ${command}`]!({
    client: new RuntimeClient(userDataPath, 10_000, null, null),
    flags: new Map<string, string | boolean>([['environment', SERVER], ...flags]),
    cwd: userDataPath,
    json: true
  })

const HELD: [string, [string, string | boolean][], string][] = [
  ['update', [], 'update'],
  ['rollback', [], 'rollback'],
  ['recover', [], 'recover'],
  ['stop', [['yes', true]], 'stop'],
  ['forget', [['yes', true]], 'forget']
]

describe('orca environment actions on a managed server need a person (BAD-1823)', () => {
  it("refuses an agent's update, rollback, recover, stop and forget with no window, doing nothing", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    for (const [command, flags] of HELD) {
      await expect(run(command, flags), command).rejects.toThrow(
        /needs a person, and an agent \(its shell has CLAUDECODE set\) asked/
      )
    }
    expect(done).toEqual([])
  })

  it('asks naming the server and the action, and acts once the person allows it', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    for (const [command, flags] of HELD) {
      await run(command, flags)
    }
    await run('update', [
      ['force', true],
      ['yes', true],
      ['reason', 'The server runs an old build.']
    ])
    expect(done).toEqual(['update', 'rollback', 'recover', 'stop', 'forget', 'update force'])
    expect(asks.map((ask) => ask.action)).toEqual(Array(6).fill('managed-server'))
    expect(asks.map((ask) => ask.detail)).toEqual([
      `Server ${SERVER}: update to this desktop's build (orca environment update).`,
      `Server ${SERVER}: roll back to its previous build (orca environment rollback).`,
      `Server ${SERVER}: recover from a failed update (orca environment recover).`,
      `Server ${SERVER}: stop it, end its terminals and unlink it (orca environment stop).`,
      `Server ${SERVER}: unlink it from this computer (orca environment forget).`,
      `Server ${SERVER}: update to this desktop's build, past its running chats and terminals, ending terminals it runs itself (orca environment update).`
    ])
    expect(asks[5]!.reason).toBe('The server runs an old build.')
  })

  it("acts at once from a person's own terminal; status and cancel-stop never ask", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const [command, flags] of HELD) {
      await run(command, flags)
    }
    vi.stubEnv('CLAUDECODE', '1')
    await run('cancel-stop')
    expect(done).toEqual(['update', 'rollback', 'recover', 'stop', 'forget', 'cancel-stop'])
    expect(confirm).not.toHaveBeenCalled()
  })

  it("acts at once from the window and a phone, and refuses a paired computer's agent", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const dispatch = (method: string, options: Parameters<RpcDispatcher['dispatch']>[1]) =>
      new RpcDispatcher({ runtime, methods: MANAGED_SERVER_METHODS }).dispatch(
        { id: '1', authToken: 'owner', method, params: { selector: SERVER } },
        options
      )
    expect((await dispatch('managedServer.stop', { caller: { kind: 'desktop' } })).ok).toBe(true)
    const phone = await dispatch('managedServer.update', {
      caller: { kind: 'paired-device', deviceId: 'phone-1' },
      callerScope: { kind: 'mobile' },
      clientKind: 'mobile'
    })
    expect(phone.ok).toBe(true)
    expect(done).toEqual(['stop', 'update'])
    expect(confirm).not.toHaveBeenCalled()
    setForkPairingPersonConfirm(null)
    const paired = await new RpcDispatcher({ runtime, methods: MANAGED_SERVER_METHODS }).dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'managedServer.forget',
        params: { selector: SERVER, callerAgentMarker: 'CLAUDECODE' }
      },
      { caller: { kind: 'paired-device', deviceId: 'desktop-1', agent: true } }
    )
    expect(JSON.stringify(paired)).toMatch(/an agent on a paired computer/)
    expect(done).toEqual(['stop', 'update'])
  })
})
