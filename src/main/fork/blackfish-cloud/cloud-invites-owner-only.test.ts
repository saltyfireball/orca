// BAD-1999: Blackfish Cloud invites are the owner's alone. Through the real fork.cloudInvites methods
// and the RPC dispatcher (and once through the runtime socket and the `orca cloud invite` handlers):
// this computer's Orca window and the orca CLI in a person's own terminal list, add and revoke; an
// agent's list and add are refused naming the owner, its revoke waits for a person's yes; a paired
// computer or phone (its window too) and a bot's teammate are refused. Only the calls to login.<domain>
// are stood in, recording what reached them.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as LoginInvites from './login-invites'

const reached = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock('./login-invites', async (orig) => {
  const invite = (invitee: string) => ({
    id: 'inv_0123456789abcdef',
    invitee,
    kind: 'login',
    source: 'manual',
    sourceRef: null,
    status: 'pending',
    createdAt: 0,
    expiresAt: 86_400_000,
    acceptedAt: null,
    acceptedLogin: null,
    revokedAt: null
  })
  return {
    ...(await orig<typeof LoginInvites>()),
    listCloudInvites: async () => {
      reached.calls.push('list')
      return [invite('octo-friend')]
    },
    addCloudInvite: async (_auth: unknown, invitee: string) => {
      reached.calls.push(`add ${invitee}`)
      return invite(invitee)
    },
    revokeCloudInvite: async (_auth: unknown, target: { id?: string; invitee?: string }) => {
      reached.calls.push(`revoke ${target.id ?? target.invitee}`)
      return 1
    },
    releaseCloudInstall: async (_auth: unknown, machineId: string) => {
      reached.calls.push(`release ${machineId}`)
      return true
    }
  }
})

import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_CLOUD_INVITES_METHODS } from '../../runtime/rpc/methods/fork/fork-cloud-invites'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_CLOUD_INVITE_HANDLERS } from '../../../cli/fork/cloud-invite-handlers'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'

const OWNER_ONLY = /Only the owner of this computer manages its Blackfish Cloud invites/
const MARKER = { callerAgentMarker: 'CLAUDECODE' }
const CALLS: [string, Record<string, unknown>][] = [
  ['fork.cloudInvites.list', {}],
  ['fork.cloudInvites.add', { invitee: 'octo-friend' }],
  ['fork.cloudInvites.revoke', { invitee: 'octo-friend' }]
]

let runtime: OrcaRuntimeService

beforeEach(() => {
  runtime = new OrcaRuntimeService()
  reached.calls = []
})

afterEach(() => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
})

const dispatch = (
  method: string,
  params: unknown,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) =>
  new RpcDispatcher({ runtime, methods: FORK_CLOUD_INVITES_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe("Blackfish Cloud invites are the owner's alone (BAD-1999)", () => {
  it("lets this computer's Orca window and a person's own terminal list, add and revoke at once", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const caller of [{ kind: 'desktop' }, { kind: 'local-cli' }] as const) {
      for (const [method, params] of CALLS) {
        const response = await dispatch(method, params, { caller })
        expect(response.ok, `${method} ${caller.kind}`).toBe(true)
      }
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(reached.calls).toEqual([
      'list',
      'add octo-friend',
      'revoke octo-friend',
      'list',
      'add octo-friend',
      'revoke octo-friend'
    ])
  })

  it("refuses an agent's list and add naming the owner, and never asks", async () => {
    const confirm = vi.fn(async () => true)
    setForkPairingPersonConfirm(confirm)
    for (const [method, params] of CALLS.slice(0, 2)) {
      const response = await dispatch(
        method,
        { ...params, ...MARKER },
        { caller: { kind: 'local-cli' } }
      )
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(OWNER_ONLY)
      expect(JSON.stringify(response), method).toMatch(/its shell has CLAUDECODE set/)
    }
    // An orca CLI that spoke the socket without its process id is read as an agent too.
    const bare = await dispatch(
      'fork.cloudInvites.add',
      { invitee: 'octo-friend' },
      { caller: { kind: 'local-cli' }, forkSocketCallerPid: null }
    )
    expect(JSON.stringify(bare)).toMatch(OWNER_ONLY)
    expect(confirm).not.toHaveBeenCalled()
    expect(reached.calls).toEqual([])
  })

  it("holds an agent's revoke for a person: refused with no window or a no, gone after a yes", async () => {
    const revoke = () =>
      dispatch(
        'fork.cloudInvites.revoke',
        { id: 'inv_0123456789abcdef', ...MARKER },
        { caller: { kind: 'local-cli' } }
      )
    const none = await revoke()
    expect(JSON.stringify(none)).toMatch(
      /revoking a Blackfish Cloud invite .* needs a person.*This host has no Orca window/
    )
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    expect((await revoke()).ok).toBe(false)
    expect(reached.calls).toEqual([])
    allow = true
    expect((await revoke()).ok).toBe(true)
    expect(reached.calls).toEqual(['revoke inv_0123456789abcdef'])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['cloud-invite-revoke', 'Invite: inv_0123456789abcdef.'],
      ['cloud-invite-revoke', 'Invite: inv_0123456789abcdef.']
    ])
  })

  it("refuses a paired computer's CLI, its window, a phone and a bot's teammate", async () => {
    const confirm = vi.fn(async () => true)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } },
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' },
      {
        caller: { kind: 'desktop' },
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-teammate' }
      }
    ] as const) {
      for (const [method, params] of CALLS) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${JSON.stringify(options)}`).toBe(false)
      }
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(reached.calls).toEqual([])
  })
})

// BAD-2048: releasing an install's claim follows list and add's rule.
describe("releasing an install's Blackfish Cloud claim is the owner's alone (BAD-2048)", () => {
  const INSTALL = { machineId: 'install-0123456789abcd' }
  it("goes from this computer's window and a person's own terminal; an agent, a paired client and a teammate are refused", async () => {
    const confirm = vi.fn(async () => true)
    setForkPairingPersonConfirm(confirm)
    for (const caller of [{ kind: 'desktop' }, { kind: 'local-cli' }] as const) {
      const response = await dispatch('fork.cloudInvites.releaseInstall', INSTALL, { caller })
      expect(response, caller.kind).toMatchObject({ ok: true, result: { released: true } })
    }
    const agent = await dispatch(
      'fork.cloudInvites.releaseInstall',
      { ...INSTALL, ...MARKER },
      { caller: { kind: 'local-cli' } }
    )
    expect(JSON.stringify(agent)).toMatch(OWNER_ONLY)
    for (const options of [
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' },
      {
        caller: { kind: 'desktop' },
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-teammate' }
      }
    ] as const) {
      const response = await dispatch('fork.cloudInvites.releaseInstall', INSTALL, options)
      expect(response.ok, JSON.stringify(options)).toBe(false)
    }
    expect(
      (
        await dispatch(
          'fork.cloudInvites.releaseInstall',
          { machineId: 'short' },
          { caller: { kind: 'desktop' } }
        )
      ).ok
    ).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
    expect(reached.calls).toEqual([`release ${INSTALL.machineId}`, `release ${INSTALL.machineId}`])
  })
})

describe('`orca cloud invite` run by an agent (BAD-1999)', () => {
  let rpcDir: string
  let server: OrcaRuntimeRpcServer

  beforeEach(async () => {
    rpcDir = mkdtempSync(join(tmpdir(), 'orca-cloud-invites-owner-'))
    server = new OrcaRuntimeRpcServer({
      runtime,
      methods: [...STATUS_METHODS, ...FORK_CLOUD_INVITES_METHODS],
      userDataPath: rpcDir,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
  })

  afterEach(async () => {
    await server.stop()
    rmSync(rpcDir, { recursive: true, force: true })
  })

  it('sends its agent marker over the socket, so add is refused naming the owner', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const ctx = {
      flags: new Map<string, string | boolean>([['invitee', 'octo-friend']]),
      client: new RuntimeClient(rpcDir, 10_000, null, null),
      cwd: rpcDir,
      json: true
    }
    await expect(FORK_CLOUD_INVITE_HANDLERS['cloud invite add']!(ctx)).rejects.toThrow(OWNER_ONLY)
    await expect(FORK_CLOUD_INVITE_HANDLERS['cloud invite list']!(ctx)).rejects.toThrow(OWNER_ONLY)
    expect(reached.calls).toEqual([])
  })
})
