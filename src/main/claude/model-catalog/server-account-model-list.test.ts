// BAD-1189: a bot, worker or chat on a paired server lists the models of the server's selected
// Claude account, not this computer's. Each host runs the real Claude catalog probe and catalog
// service under its own account folder, and answers through its real agentSession.modelCatalog RPC
// handler. The bot picker's catalog read and `orca models list --environment` reach the server
// through the runtime RPC transport, the one seam stubbed here with the CLI's reply. Each call
// reaches the server's handler as a paired caller with the capabilities that client sends, so the
// host's chat gate runs as it does over the socket.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

const transport = vi.hoisted(() => ({
  route: null as null | ((target: { kind: string }, method: string, params: unknown) => unknown)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: { kind: string }, method: string, params: unknown) =>
    transport.route!(target, method, params)
}))

import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import { agentPickerModels } from '../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { keptSetupCatalog } from '../../../shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import type { AgentPickerEntry } from '../../../shared/agent-launch/picker/agent-launch-picker'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createAgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service'
import { STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS } from '../../runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-options-read'
import { FORK_MODELS_LIST_HANDLERS } from '../../../cli/fork/models-list-handlers'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import {
  CLI_CLIENT_CAPABILITIES,
  clientCapabilitiesFor
} from '../../../cli/runtime/connection/websocket-transport'
import { createClaudeModelCatalogProbe } from './claude-model-catalog-probe'
import { withFlatParts } from '../../fork/flat-runtime.test-fixture'

// The bot picker's reads live in the renderer, whose `@/` imports only vitest resolves; the node
// typecheck project cannot, so the module is loaded by a path it does not follow.
const PICKER_READS = '../../../renderer/src/components/agent/agent-launch-picker-host-reads'
type PickerReads = {
  agentPickerModelCatalogReads: (input: {
    target: { kind: 'environment'; environmentId: string }
    worktree: string
  }) => {
    catalog: (
      entry: AgentPickerEntry,
      waitForListing: boolean,
      signal: AbortSignal
    ) => Promise<AgentSessionModelCatalogResult | undefined>
  }
}

const roots: string[] = []
afterEach(() => {
  transport.route = null
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const BASE_ROWS = [
  { value: 'default', displayName: 'Default', resolvedModel: 'claude-sonnet-5-5' },
  { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-sonnet-5-5' },
  { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' }
]
// Made-up models only the server's selected account lists.
const SERVER_EXTRA_ROWS = [
  { value: 'claude-quasar-7-3', displayName: 'Quasar 7.3', resolvedModel: 'claude-quasar-7-3' }
]

function cliReply(models: unknown[]): string {
  const frame = (id: string, response: unknown) =>
    JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: id, response }
    })
  return [
    frame('orca-model-discovery', { models }),
    frame('orca-model-settings', { applied: {}, effective: { env: {} } }),
    frame('orca-signin-discovery', { account: { tokenSource: 'claude.ai' } })
  ].join('\n')
}

/** One Orca host: its selected Claude account's folder, its catalog, its RPC handler. */
function host(accountHome: string, rows: unknown[]) {
  const listings: string[] = []
  const probe = createClaudeModelCatalogProbe({
    resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
    resolveInheritedEnv: async () => ({ PATH: process.env.PATH ?? '' }),
    resolveAuthPolicy: () => ({ account: 'managed' }),
    runListing: async (_launch, options) => {
      listings.push(options.inheritedEnv?.CLAUDE_CONFIG_DIR ?? '')
      return cliReply(rows)
    }
  })
  const catalog = createAgentModelCatalogService({
    store: new AgentModelCatalogStore({ now: () => Date.now() }),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () =>
      agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, accountHome),
    recordWorkspacePath: async () => null,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: { claude: probe }
  })
  const method = STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS.find(
    (candidate) => candidate.name === 'agentSession.modelCatalog'
  )!
  const runtime = withFlatParts({
    structuredAgentModelCatalog: async () => catalog,
    modelCatalogWorkspaceFolder: { resolve: async () => null }
  })
  /** A paired caller (the app or the CLI) names the capabilities it sent; this host's own caller none. */
  const call = (params: unknown, clientCapabilities?: readonly string[]) =>
    (method.handler as (params: unknown, ctx: unknown) => Promise<AgentSessionModelCatalogResult>)(
      params,
      clientCapabilities ? { runtime, clientKind: 'runtime', clientCapabilities } : { runtime }
    )
  return { call, listings, stop: () => catalog.stop() }
}

describe('model list of a paired server', () => {
  it("lists the server account's models for a bot there, and orca models list reads the same", async () => {
    const root = mkdtempSync(join(tmpdir(), 'server-account-models-'))
    roots.push(root)
    const server = host(join(root, 'server-account'), [...BASE_ROWS, ...SERVER_EXTRA_ROWS])
    const local = host(join(root, 'local-account'), BASE_ROWS)
    const hosts: string[] = []
    transport.route = (target, method, params) => {
      expect(method).toBe('agentSession.modelCatalog')
      hosts.push(target.kind)
      // The app reaches a paired server with its desktop client capabilities.
      return target.kind === 'environment'
        ? server.call(params, ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
        : local.call(params)
    }

    // The bot picker's read for a bot whose folder workspace is on the paired server.
    const { agentPickerModelCatalogReads } = (await import(PICKER_READS)) as PickerReads
    const reads = agentPickerModelCatalogReads({
      target: { kind: 'environment', environmentId: 'env-devbox' },
      worktree: 'id:bot-home-folder'
    })
    const entry = { agent: 'claude', label: 'Claude' } as AgentPickerEntry
    let catalog = await reads.catalog(entry, true, new AbortController().signal)
    for (let tries = 0; catalog?.listingInProgress && tries < 50; tries++) {
      catalog = await reads.catalog(entry, true, new AbortController().signal)
    }
    expect(catalog?.origin).toBe('probe')
    const rows = agentPickerModels(
      { agent: 'claude', catalog: keptSetupCatalog('claude', catalog!) },
      'chat'
    )
      .filter((row) => !row.hidden)
      .map((row) => [row.id, row.label])
    expect(rows).toEqual(expect.arrayContaining([['claude-quasar-7-3', 'Quasar 7.3']]))
    // Listed under the server's account folder; this computer's catalog was never asked.
    expect(server.listings).toEqual([join(root, 'server-account')])
    expect(local.listings).toEqual([])
    expect(hosts.every((kind) => kind === 'environment')).toBe(true)

    // `orca models list --environment devbox`: the CLI's client is the server's.
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
    const ctx = {
      flags: new Map([['agent', 'claude']]),
      json: true,
      cwd: root,
      client: {
        call: async (method: string, params: unknown) => ({
          id: 'req-1',
          ok: true,
          result: await (method === 'agentSession.modelCatalog'
            ? server.call(params, clientCapabilitiesFor(method))
            : Promise.reject(new Error(method))),
          _meta: { runtimeId: 'server-runtime' }
        })
      }
    } as unknown as HandlerContext
    await FORK_MODELS_LIST_HANDLERS['models list'](ctx)
    log.mockRestore()
    const printed = JSON.parse(lines.join('\n')) as {
      result: { origin: string; models: { id: string; label: string; default: boolean }[] }
    }
    expect(printed.result.origin).toBe('probe')
    expect(printed.result.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'claude-quasar-7-3', label: 'Quasar 7.3', default: false }),
        expect.objectContaining({ id: 'claude-sonnet-5-5', default: true })
      ])
    )
    expect(local.listings).toEqual([])
    server.stop()
    local.stop()
  })

  it('refuses a paired CLI caller that does not say it speaks chats (the bug the method capabilities fix)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'server-account-models-'))
    roots.push(root)
    const server = host(join(root, 'server-account'), BASE_ROWS)
    await expect(
      server.call({ agent: 'claude', waitForListing: true }, CLI_CLIENT_CAPABILITIES)
    ).rejects.toThrow('structured_agent_session_unsupported')
    expect(server.listings).toEqual([])
    server.stop()
  })
})
