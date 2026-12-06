// BAD-1377: a chat's MCP profile also narrows the host's MCP list (Orca's MCP servers page), and a
// bot's own tools still reach the chat. Each case runs an agent's real launch part with a session
// that has a bot tool and two host-list servers; the Claude case then runs the stream-json
// connection's own step (forkClaudeMcpOffArgv) that writes the MCP config file Claude is handed.
// Server names are made up.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpServer } from '../../acp/generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../../acp/launch/acp-launch-registry'
import { acpStructuredLaunchPart } from '../../acp/launch/acp-structured-launch-resolution'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { claudeStructuredLaunchPart } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { sessionHostMcpDelivered } from '../../mcp-servers/session-host-mcp-delivery'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { BotToolServer } from '../../../shared/bot-tools'
import type { ForkMcpProfileSettings } from '../../../shared/fork/mcp-profiles'
import { forkClaudeMcpOffArgv } from './mcp-bot-tools-launch'
import { forkMcpCodexProfileOff } from './mcp-codex-acp-launch'
import { runInForkMcpLaunchScope } from './mcp-launch-scope'
import {
  forkMcpChat,
  installForkMcpProfiles,
  noteForkMcpNewChat,
  uninstallForkMcpProfilesForTests
} from './mcp-profiles-service'

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

const BOT_TOOL: BotToolServer = { name: 'notes', command: '/opt/notes-mcp', args: [] }
const HOST: BotToolServer[] = [
  { name: 'wiki', command: '/opt/wiki-mcp', args: [] },
  { name: 'tracker', command: '/opt/tracker-mcp', args: [] }
]

let root: string
let cwd: string
let settings: ForkMcpProfileSettings

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'fork-mcp-host-list-'))
  cwd = join(root, 'repo')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(join(root, 'agent-home'), { recursive: true })
  writeFileSync(join(root, 'agent-home', '.claude.json'), '{}')
  settings = { forkMcpProfiles: [{ name: 'lean', mode: 'allow', servers: ['wiki'] }] }
  await installForkMcpProfiles({
    readSettings: () => settings,
    dataFolder: join(root, 'data'),
    chatStateFile: null
  })
})

afterEach(() => {
  uninstallForkMcpProfilesForTests()
  rmSync(root, { recursive: true, force: true })
})

/** A chat created by a start that names `profile` (or none), as the dispatcher's scope notes it. */
function noteChat(sessionId: string, agent: string, profile?: string): void {
  runInForkMcpLaunchScope({ kind: 'worker', ...(profile ? { profile } : {}) }, () =>
    noteForkMcpNewChat(sessionId, agent)
  )
}

/** A bot chat's servers: its own tool and the host list's two. */
const sessionTools = (): Promise<SessionMcpTools> =>
  SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:9', token: 'relay-token' }) },
    { bot: { botId: 'bot-1', folder: join(root, 'bot') }, agent: 'claude' },
    { own: [BOT_TOOL], host: { folder: join(root, 'host'), servers: HOST } }
  )

function basis(sessionId: string, agent: string, accountHome: unknown): StructuredAgentLaunchBasis {
  const env = { PATH: '/usr/bin', HOME: root }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record fields a fresh chat's launch reads.
  const record = {
    sessionId,
    provider: agent,
    accountHome,
    providerHandleChain: [],
    location: {},
    options: {}
  } as never
  return {
    record,
    launchDirectory: async () => cwd,
    baseEnvironment: async () => env,
    launchEnv: () => ({}),
    environment: async () => env,
    visuals: async () => null,
    instructions: async () => null,
    toolServers: sessionTools,
    linkedSkills: async () => NO_LINKED_SKILLS,
    ownSkills: async () => [],
    linkedSkillsRefused: () => undefined,
    commandSettings: () => ({}),
    readOnly: null,
    toolFree: false
  }
}

const identity = (sessionId: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch parts read only the session id.
  ({ sessionId }) as never

/** The servers a Claude chat's real launch hands to Claude: the launch resolution's options, then
 *  the stream-json connection's step that moves them into the launch's MCP config file. */
async function claudeLoads(sessionId: string): Promise<{ strict: boolean; servers: string[] }> {
  const part = claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the account kind.
    resolveAuthPolicy: () => ({ account: 'system' }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stock CLI path, never run.
    resolveCommand: () => ({ command: '/opt/claude/bin/claude', prefixArgs: [] }) as never,
    hasTranscript: async () => false
  })
  const home = { variable: 'CLAUDE_CONFIG_DIR', path: join(root, 'agent-home') }
  const { launch } = await part(basis(sessionId, 'claude', home), identity(sessionId))
  const { options, onExit } = await forkClaudeMcpOffArgv({ options: launch.options, cwd })
  // Every server either rides in the SDK's own channel or in the file --mcp-config names.
  const file = options.extraArgs?.['mcp-config']
  const inFile = file ? Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcpServers) : []
  onExit(() => undefined)()
  return {
    strict: options.extraArgs !== undefined && 'strict-mcp-config' in options.extraArgs,
    servers: [...inFile, ...Object.keys(options.mcpServers ?? {})].sort()
  }
}

describe('a Claude chat with an MCP profile', () => {
  it('"none" loads no host-list server; the bot\'s own tool still reaches it', async () => {
    noteChat('claude-1', 'claude', 'none')
    expect(await claudeLoads('claude-1')).toEqual({ strict: true, servers: ['notes'] })
    expect(sessionHostMcpDelivered('claude-1')).toEqual(new Set())
    expect((await forkMcpChat('claude-1'))?.last).toMatchObject({
      applied: true,
      servers: [],
      hostDropped: ['wiki', 'tracker']
    })
  })

  it('a named profile loads only the host-list servers it names', async () => {
    noteChat('claude-2', 'claude', 'lean')
    expect(await claudeLoads('claude-2')).toEqual({ strict: true, servers: ['notes', 'wiki'] })
    expect((await forkMcpChat('claude-2'))?.last).toMatchObject({
      servers: ['wiki'],
      hostDropped: ['tracker']
    })
  })

  it('a chat without a profile still gets the whole host list', async () => {
    noteChat('claude-3', 'claude')
    expect(await claudeLoads('claude-3')).toEqual({
      strict: false,
      servers: ['notes', 'tracker', 'wiki']
    })
  })
})

describe('a Codex chat with an MCP profile', () => {
  const codexServer = {
    request: vi.fn(async () => ({ config: { mcp_servers: { own: {} } }, origins: {} }))
  }

  async function codexLaunch(sessionId: string) {
    mkdirSync(join(root, 'codex-home'), { recursive: true })
    const part = codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read only for a resumed thread; this one is new.
      savedSession: {} as never,
      resolveCommand: () => ({ command: '/opt/codex/bin/codex', prefixArgs: [] })
    })
    const home = { variable: 'CODEX_HOME', path: join(root, 'codex-home') }
    const { launch } = await part(basis(sessionId, 'codex', home), identity(sessionId))
    return { ...launch, cwd }
  }

  const threadServers = (launch: { threadConfig?: Record<string, unknown> }) =>
    [
      ...new Set(
        Object.keys(launch.threadConfig ?? {}).flatMap(
          (key) => /^mcp_servers\.([^.]+)\./.exec(key)?.[1] ?? []
        )
      )
    ].sort()

  it('keeps only the host-list servers the profile names, and the bot tool', async () => {
    noteChat('codex-1', 'codex', 'lean')
    const launch = await codexLaunch('codex-1')
    expect(threadServers(launch)).toEqual(['notes', 'wiki'])
    await forkMcpCodexProfileOff(codexServer, launch)
    expect((await forkMcpChat('codex-1'))?.last).toMatchObject({
      servers: ['wiki'],
      hostDropped: ['tracker']
    })
    noteChat('codex-2', 'codex', 'none')
    expect(threadServers(await codexLaunch('codex-2'))).toEqual(['notes'])
    noteChat('codex-3', 'codex')
    expect(threadServers(await codexLaunch('codex-3'))).toEqual(['notes', 'tracker', 'wiki'])
  })
})

describe('an OMP chat with an MCP profile', () => {
  const own: McpServer = { name: 'browser', command: '/opt/browser', args: [], env: [] }
  const omp: AcpLaunchSpec = { ...acpLaunchSpecFor('omp')!, ownMcpServers: async () => [own] }

  async function ompLoads(sessionId: string): Promise<string[]> {
    const part = acpStructuredLaunchPart(omp, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read only for a resumed session; this one is new.
      savedSession: {} as never,
      resolveCommand: () => '/opt/omp/bin/omp',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the probe's answer as the launch reads it.
      probeVersion: async () => ({ status: 'ok', version: '99.0.0' }) as never,
      dataDirectory: join(root, 'data'),
      inheritedEnv: {}
    })
    const home = { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'agent-home') }
    const { launch } = await part(basis(sessionId, 'omp', home), identity(sessionId))
    return (launch.mcpServers ?? []).map((one) => one.name).sort()
  }

  it('keeps only the host-list servers the profile names, and the bot tool', async () => {
    noteChat('omp-1', 'omp', 'lean')
    expect(await ompLoads('omp-1')).toEqual(['notes', 'wiki'])
    expect((await forkMcpChat('omp-1'))?.last).toMatchObject({
      servers: ['wiki'],
      hostDropped: ['tracker']
    })
    noteChat('omp-2', 'omp', 'none')
    expect(await ompLoads('omp-2')).toEqual(['notes'])
    noteChat('omp-3', 'omp')
    expect(await ompLoads('omp-3')).toEqual(['browser', 'notes', 'tracker', 'wiki'])
  })
})
