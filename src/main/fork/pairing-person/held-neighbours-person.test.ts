// BAD-1827: three methods beside held ones follow their neighbours' caller rule. managedRuntime.install
// and remove (beside agentCliUpdate.run, BAD-1788), bots.links.unlink (beside bots.github.unlink and
// bots.linear.unlink, BAD-1760) and fork.updateInstallWait.resolve's Restart Now (beside
// fork.serverUpdate.apply, BAD-1683): none is called by an orca command, so the orca CLI calling one is
// an agent speaking the RPC by hand. It waits for a person's yes in the app and is refused with no
// window or from a paired computer's agent; the window, a paired window and a phone go at once.
// Through the runtime socket with the owner's token, the RPC admission and the real methods; only
// the installation, the connector cloud and the held install are stand-ins that record what reached them.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reached = vi.hoisted(() => [] as string[])
vi.mock('../../node-runtime/managed-runtime-installation', () => ({
  ManagedRuntimeInstallation: class {
    constructor(readonly agent: string) {}
    install() {
      reached.push(`install ${this.agent}`)
    }
    remove() {
      reached.push(`remove ${this.agent}`)
    }
    status() {
      return { phase: 'idle' }
    }
  }
}))
vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => tmpdir()
}))
vi.mock('../../acp/registry/custom-acp-registry-install', () => ({
  installCustomAcpRegistryAgent: async ({ registryId }: { registryId: string }) => {
    reached.push(`acp install ${registryId}`)
    return {}
  },
  removeCustomAcpRegistryRuntime: async (_dir: string, registryId: string) => {
    reached.push(`acp remove ${registryId}`)
    return {}
  }
}))
vi.mock('../../acp/registry/acp-registry-probe', () => ({
  probeCustomAcpAgent: async ({ command }: { command: string }) => {
    reached.push(`acp run ${command}`)
    return {}
  }
}))
vi.mock('../restart-guard/restart-guard-hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveForkRemoteInstallWait: (choice: string) => {
    reached.push(`install-wait ${choice}`)
    return true
  }
}))
vi.mock('../../runtime/rpc/methods/bots/access/caller-gates', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Team sharing is off in the fork; on here, so an allowed unlink reaches the connector cloud.
  requireTeamSharing: () => {}
}))

import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { MANAGED_RUNTIME_INSTALL_METHODS } from '../../runtime/rpc/methods/host-management/managed-runtime-install'
import { ACP_REGISTRY_METHODS } from '../../runtime/rpc/methods/acp-registry/acp-registry-methods'
import { BOT_LINKS_METHODS } from '../../runtime/rpc/methods/bots/connectors/bots-links'
import { FORK_SERVER_UPDATE_METHODS } from '../../runtime/rpc/methods/fork/fork-server-update'
import { RuntimeClient } from '../../../cli/runtime/client'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { FORK_CONNECTOR_SETUP_HELD, FORK_CONNECTOR_SETUP_OPEN } from './connector-setup-person'

const METHODS = [
  ...MANAGED_RUNTIME_INSTALL_METHODS,
  ...BOT_LINKS_METHODS,
  ...ACP_REGISTRY_METHODS,
  ...FORK_SERVER_UPDATE_METHODS
]

type Call = [method: string, params: unknown, reaches: string]
const HELD: Call[] = [
  ['managedRuntime.install', { agent: 'claude' }, 'install claude'],
  ['managedRuntime.remove', { agent: 'claude' }, 'remove claude'],
  [
    'bots.links.unlink',
    { source: 'linear', workspaceId: 'ws-1', userId: 'user-1' },
    'bots.links.unlink'
  ],
  ['fork.updateInstallWait.resolve', { choice: 'now' }, 'install-wait now'],
  // v1.4.328: installing or running an ACP agent's program, beside a custom agent's save (BAD-2053).
  ['acpRegistry.install', { registryId: 'acme', distribution: 'npx' }, 'acp install acme'],
  [
    'acpRegistry.probe',
    { command: '/tmp/any-program', args: ['--serve'], env: { TOKEN: 'made-up' } },
    'acp run /tmp/any-program'
  ],
  ['acpRegistry.removeRuntime', { registryId: 'acme' }, 'acp remove acme']
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let calling = ''

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-held-neighbours-'))
  runtime = new OrcaRuntimeService()
  reached.length = 0
  // Signed out on this test runtime: an unlink that reaches the connector cloud is recorded.
  vi.spyOn(runtime.parts.bots, 'getConnectorCloud').mockImplementation(() => {
    reached.push(calling)
    return null
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...METHODS],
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

const cliCall = (method: string, params: unknown) => {
  calling = method
  return new RuntimeClient(rpcDir, 10_000, null, null).call(method, params)
}

const dispatch = (
  method: string,
  params: unknown,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) => {
  calling = method
  return new RpcDispatcher({ runtime, methods: METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )
}

describe('methods beside held ones need a person when an agent calls them (BAD-1827)', () => {
  it('refuses each from the orca CLI on a host with no window, and nothing is reached', async () => {
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /needs a person, and the orca CLI on this host, calling the .* RPC directly asked\. This host has no Orca window/
      )
    }
    expect(reached).toEqual([])
  })

  it('asks in the app, naming what each does, and goes only after Allow', async () => {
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
      ['managed-runtime', "Install Orca's own copy of claude on this host."],
      [
        'managed-runtime',
        "Remove Orca's own copy of claude from this host, stopping its running chats first."
      ],
      [
        'connector-setup',
        "Unlink a person's linked account from this host's Orca account (Linear user user-1, Linear workspace ws-1)."
      ],
      [
        'host-update',
        'Restart this host now to install the update it holds for busy agents, cutting their turns (fork.updateInstallWait.resolve).'
      ],
      ['custom-acp-agent', 'Install acme (npx) from the ACP registry on this host.'],
      [
        'custom-acp-agent',
        'Run on this host, to see whether it is an ACP agent: /tmp/any-program --serve\nSets env: TOKEN'
      ],
      ['custom-acp-agent', 'Delete the installed program of acme (ACP registry) from this host.']
    ])
    allow = true
    for (const [method, params] of HELD) {
      await cliCall(method, params)
    }
    expect(reached).toEqual(HELD.map(([, , reaches]) => reaches))
  })

  it("lets Stop Waiting and managedRuntime's reads go at once, and refuses a paired computer's agent", async () => {
    await cliCall('fork.updateInstallWait.resolve', { choice: 'stop' })
    expect(reached).toEqual(['install-wait stop'])
    reached.length = 0
    for (const [method, params] of HELD) {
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
      { caller: { kind: 'desktop' }, clientKind: undefined },
      {
        caller: { kind: 'paired-device', deviceId: 'window-1' },
        clientKind: 'runtime',
        clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
      },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    ] as const) {
      reached.length = 0
      // Upstream refuses a phone the ACP registry.
      const open = HELD.filter(
        ([method]) => options.clientKind !== 'mobile' || !method.startsWith('acpRegistry.')
      )
      for (const [method, params] of open) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${JSON.stringify(options.caller)}`).toBe(true)
      }
      expect(reached).toEqual(open.map(([, , reaches]) => reaches))
    }
    expect(confirm).not.toHaveBeenCalled()
  })

  it('lists bots.links.unlink with the held connector setup methods and bots.links.list as a read', () => {
    expect(BOT_LINKS_METHODS.map((m) => m.name).sort()).toEqual(
      [...Object.keys(FORK_CONNECTOR_SETUP_HELD.links), ...FORK_CONNECTOR_SETUP_OPEN.links].sort()
    )
    expect(Object.keys(FORK_CONNECTOR_SETUP_HELD.links)).toEqual(['bots.links.unlink'])
  })
})
