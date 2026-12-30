// BAD-2239: a CLI that stops answering a model listing is ended with its children, and the next
// request lists again. The real service, probes and processes run; only the CLI is a stand-in.
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))

import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { createAcpModelCatalogProbe } from '../../acp/discovery/acp-model-catalog-probe'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { createClaudeModelCatalogProbe } from '../../claude/model-catalog/claude-model-catalog-probe'
import { createCodexModelCatalogProbe } from '../../codex/structured/catalog/codex-model-catalog-probe'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { GOOSE_LAUNCH_SPEC } from '../../goose/goose-acp-launch-spec'
import { KIRO_LAUNCH_SPEC } from '../../kiro/kiro-acp-launch-spec'
import type { AgentModelCatalogProbe } from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { createAgentModelCatalogService } from '../../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createPiModelCatalogProbe } from '../../pi/rpc/options/rpc-model-catalog-probe'
import { createStandInCli } from './model-listing-limit.test-fixture'

type Cli = ReturnType<typeof createStandInCli>
type Agent = 'claude' | 'codex' | 'pi' | 'kiro' | 'goose' | 'cursor'

const REAL_WAIT = { timeout: 20_000, interval: 50 }
const LIMIT_MS = 120_000

const commandOf = (cli: Cli) => () => ({ command: cli.command, prefixArgs: [] })
const environmentOf = (cli: Cli) => async () => ({ PATH: process.env.PATH ?? '', HOME: cli.root })

const acpProbe = (spec: AcpLaunchSpec) => (cli: Cli) =>
  createAcpModelCatalogProbe(spec, {
    dataDirectory: cli.root,
    homePath: cli.root,
    resolveEnvironment: environmentOf(cli),
    resolveCommand: () => cli.command
  })

const PROBES: Record<Agent, { home: string; probe: (cli: Cli) => AgentModelCatalogProbe }> = {
  claude: {
    home: 'CLAUDE_CONFIG_DIR',
    probe: (cli) =>
      createClaudeModelCatalogProbe({
        resolveCommand: commandOf(cli),
        resolveInheritedEnv: environmentOf(cli),
        resolveAuthPolicy: () => ({ account: 'managed' })
      })
  },
  codex: {
    home: 'CODEX_HOME',
    probe: (cli) =>
      createCodexModelCatalogProbe({
        resolveCommand: commandOf(cli),
        resolveEnvironment: environmentOf(cli)
      })
  },
  pi: {
    home: 'PI_CODING_AGENT_DIR',
    probe: (cli) =>
      createPiModelCatalogProbe({
        homePath: cli.root,
        resolveCommand: () => cli.command,
        resolveEnvironment: environmentOf(cli)
      })
  },
  kiro: { home: 'KIRO_HOME', probe: acpProbe(KIRO_LAUNCH_SPEC) },
  goose: { home: 'GOOSE_PATH_ROOT', probe: acpProbe(GOOSE_LAUNCH_SPEC) },
  cursor: { home: 'CURSOR_CONFIG_DIR', probe: acpProbe(CURSOR_LAUNCH_SPEC) }
}

function standIn(agent: Agent) {
  const cli = createStandInCli()
  vi.stubEnv('ORCA_USER_DATA_PATH', cli.root)
  onTestFinished(() => cli.dispose())
  const { home, probe } = PROBES[agent]
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () =>
      agentSessionAccountHome({ accountHomeVariable: home }, cli.home),
    recordWorkspacePath: async () => null,
    workspaceMayOverrideDefaultModel: async () => false,
    probes: { [agent]: probe(cli) }
  })
  onTestFinished(() => service.stop())
  return {
    ...cli,
    /** Unless it waits, it answers at once with what is listed so far. */
    read: async (waitForListing = true) => {
      const answer = await service.read({ agent, waitForListing })
      return answer.origin === 'unknown' ? [] : answer.models.map((model) => model.id)
    },
    isListing: async () =>
      (await service.read({ agent, waitForListing: false })).listingInProgress === true
  }
}

const LISTED = expect.arrayContaining([expect.stringMatching(/stand-in-model$/)])

// Timers follow the real clock, and a test may skip ahead on them; processes always run in real time.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.skipIf(process.platform === 'win32').each<[string, Agent, string[]]>([
  ['Claude', 'claude', ['version']],
  ['Claude, after its models', 'claude', ['version', 'orca-model-discovery']],
  ['Codex, after initialize', 'codex', ['version', 'initialize']],
  ['Pi', 'pi', ['version']],
  ['Pi, asked its version', 'pi', []],
  ['an ACP agent with a listing command', 'kiro', ['version']],
  ['an ACP agent that lists in a session', 'goose', ['version', 'initialize']],
  ['an ACP agent that lists after initialize', 'cursor', ['version', 'initialize']]
])(
  'ends a hung listing and lists again: %s',
  async (_case, agent, answers) => {
    const cli = standIn(agent)
    cli.answer(...answers)
    const first = cli.read()
    await vi.waitFor(() => expect(cli.isStuck()).toBe(true), REAL_WAIT)
    if (answers.includes('orca-model-discovery')) {
      await vi.waitFor(async () => expect(await cli.read(false)).toEqual(LISTED), REAL_WAIT)
    }
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 20_000)
    expect(cli.alive()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(21_000)
    await first
    await vi.waitFor(() => expect(cli.alive()).toEqual([]), REAL_WAIT)
    expect(cli.starts()).toHaveLength(1)

    cli.answer('all')
    // A new start is held back for 5 s once the stop is done, which the test cannot see.
    await vi.waitFor(async () => {
      expect(await cli.read()).toEqual(LISTED)
      expect(cli.starts()).toHaveLength(2)
    }, REAL_WAIT)
  },
  60_000
)

it.skipIf(process.platform === 'win32')(
  'keeps a slow listing that is still answering',
  async () => {
    // Over a quarter of an hour on the clock, which once counted as a changed CLI (BAD-2278).
    vi.setSystemTime(Date.UTC(2026, 0, 15, 12, 14))
    const cli = standIn('claude')
    cli.answer('version')
    void cli.read()
    await vi.waitFor(() => expect(cli.starts()).toHaveLength(1), REAL_WAIT)
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 20_000)
    cli.answer('version', 'orca-model-discovery')
    await vi.waitFor(async () => expect(await cli.read(false)).toEqual(LISTED), REAL_WAIT)
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 20_000)
    expect(cli.alive()).not.toEqual([])
    cli.answer('all')
    await vi.waitFor(() => expect(cli.alive()).toEqual([]), REAL_WAIT)
    // A read before the listing has ended joins it and proves nothing.
    await vi.waitFor(async () => expect(await cli.isListing()).toBe(false), REAL_WAIT)
    expect(await cli.read()).toEqual(LISTED)
    expect(cli.starts()).toHaveLength(1)
  },
  60_000
)
