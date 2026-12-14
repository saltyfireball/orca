// BAD-1782: upstream's workspaceCleanup.applyRules (new cleanup rules and the removal pass they run)
// and workspaceCleanup.deleteOldOrcaChats (deletes old chats, turns on deleteOrcaChatsWithWorkspace)
// wait for a person when the orca CLI calls them, and when the caller's kind is unknown; with no
// window they are refused. The preview, the old chats preview and the person's own calls go as
// before. Through the runtime socket with the owner's token, the RPC admission and the real
// workspaceCleanup methods; the cleanup runner is a stand-in that records what reached it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { WORKSPACE_CLEANUP_RUNNER_METHODS } from '../../runtime/rpc/methods/workspaces/workspace-cleanup-runner-methods'
import { RuntimeClient } from '../../../cli/runtime/client'
import { normalizeWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

const reached = vi.hoisted(() => [] as string[])

vi.mock('../../workspaces/cleanup/workspace-cleanup-runner-registry', () => ({
  ensureWorkspaceCleanupRunner: async () => ({
    preview: async () => {
      reached.push('preview')
      return { rows: [] }
    },
    applyRules: async () => {
      reached.push('applyRules')
      return { status: 'done', deleted: 0, freedBytes: 0, kept: 0 }
    },
    oldOrcaChats: {
      preview: async () => {
        reached.push('oldOrcaChats')
        return null
      },
      delete: async () => {
        reached.push('deleteOldOrcaChats')
        return { status: 'expired' }
      }
    }
  })
}))

const rules = normalizeWorkspaceCleanupRules(undefined)
const HELD: [string, unknown][] = [
  [
    'workspaceCleanup.applyRules',
    { rules, expectedRules: rules, worktreeIds: ['wt-1', 'wt-2'], timeoutMs: 1000 }
  ],
  [
    'workspaceCleanup.deleteOldOrcaChats',
    { previewId: '00000000-0000-4000-8000-000000000001', replyBy: Date.now() + 60_000 }
  ]
]
const OPEN: [string, unknown][] = [
  ['workspaceCleanup.preview', {}],
  ['workspaceCleanup.oldOrcaChats', undefined]
]
const reachedName = (method: string) => method.replace('workspaceCleanup.', '')

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-workspace-cleanup-person-'))
  runtime = new OrcaRuntimeService()
  reached.length = 0
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...WORKSPACE_CLEANUP_RUNNER_METHODS],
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

type Options = Parameters<RpcDispatcher['dispatch']>[1]
const dispatch = (method: string, params: unknown, options: Options) =>
  new RpcDispatcher({ runtime, methods: WORKSPACE_CLEANUP_RUNNER_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe("an agent's workspace cleanup rules and old chat deletes need a person (BAD-1782)", () => {
  it('refuses the orca CLI on a host with no window, and lets the previews go', async () => {
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /workspace cleanup rules .* needs a person, and the orca CLI on this host, calling the workspaceCleanup RPC directly asked\. This host has no Orca window/
      )
    }
    expect(reached).toEqual([])
    for (const [method, params] of OPEN) {
      await expect(cliCall(method, params), method).resolves.toBeDefined()
    }
    expect(reached).toEqual(OPEN.map(([name]) => reachedName(name)))
  })

  it('asks in the app, names what the call does, and goes only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
    }
    expect(reached).toEqual([])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      [
        'workspace-cleanup',
        'Save new workspace cleanup rules (workspaceCleanupPolicy) and run them now on 2 workspaces, which may remove them.'
      ],
      [
        'workspace-cleanup',
        "Delete the old Orca chats of deleted workspaces and turn on deleting a workspace's Orca chats with it (deleteOrcaChatsWithWorkspace)."
      ]
    ])
    allow = true
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).resolves.toBeDefined()
    }
    expect(reached).toEqual(HELD.map(([name]) => reachedName(name)))
  })

  it("refuses a paired computer's orca CLI and a caller of unknown kind", async () => {
    for (const options of [
      { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } },
      // A paired client that is neither a phone nor a window that says it is one.
      { caller: { kind: 'paired-device', deviceId: 'other-1' }, clientKind: 'runtime' },
      // A declared client with no transport identity.
      { clientKind: 'runtime' }
    ] as Options[]) {
      for (const [method, params] of HELD) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${JSON.stringify(options)}`).toBe(false)
        expect(JSON.stringify(response)).toMatch(/needs a person/)
      }
    }
    expect(reached).toEqual([])
  })

  it('lets the window, a paired window and a phone go at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'desktop' } },
      {
        caller: { kind: 'paired-device', deviceId: 'window-1' },
        clientKind: 'runtime',
        clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
      },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    ] as Options[]) {
      reached.length = 0
      for (const [method, params] of [...HELD, ...OPEN]) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${JSON.stringify(options)}`).toBe(true)
      }
      expect(reached).toEqual([...HELD, ...OPEN].map(([name]) => reachedName(name)))
    }
    expect(confirm).not.toHaveBeenCalled()
  })
})
