// BAD-1228: an MCP profile on a Codex chat and an ACP chat, through each agent's real launch part
// (`codexStructuredLaunchPart`, `acpStructuredLaunchPart`) and the Codex session start's step that
// turns the dropped servers off. The chat is noted the way a CLI start notes it (launch scope, then
// chat creation), and the server names are made up.
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpServer } from '../../acp/generated/acp-protocol.generated'
import { ACP_LAUNCH_SPECS, acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { acpStructuredLaunchPart } from '../../acp/launch/acp-structured-launch-resolution'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { museMspLaunchPart } from '../../muse/msp/msp-launch'
import { zcodeStructuredLaunchPart } from '../../zcode/structured/launch/zcode-structured-launch-resolution'
import { codexStructuredLaunchPart } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  FORK_MCP_PROFILE_CHAT_AGENTS,
  type ForkMcpProfileSettings
} from '../../../shared/fork/mcp-profiles'
import { forkMcpCodexProfileOff } from './mcp-codex-acp-launch'
import { runInForkMcpLaunchScope } from './mcp-launch-scope'
import { withForkMcpLaunchScope } from './mcp-dispatch-scope'
import {
  forkMcpChat,
  installForkMcpProfiles,
  noteForkMcpNewChat,
  uninstallForkMcpProfilesForTests
} from './mcp-profiles-service'

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

let root: string
let cwd: string
let settings: ForkMcpProfileSettings

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fork-mcp-codex-acp-'))
  cwd = join(root, 'repo')
  await mkdir(cwd, { recursive: true })
  await mkdir(join(root, 'codex-home'), { recursive: true })
  settings = { forkMcpProfiles: [{ name: 'lean', mode: 'allow', servers: ['notes'] }] }
  await installForkMcpProfiles({
    readSettings: () => settings,
    dataFolder: join(root, 'data'),
    chatStateFile: null
  })
})

afterEach(async () => {
  uninstallForkMcpProfilesForTests()
  await rm(root, { recursive: true, force: true })
})

/** A chat created by a start that names `profile` (or none), as the dispatcher's scope notes it. */
function noteChat(sessionId: string, agent: string, profile?: string): void {
  runInForkMcpLaunchScope({ kind: 'worker', ...(profile ? { profile } : {}) }, () =>
    noteForkMcpNewChat(sessionId, agent)
  )
}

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
    toolServers: async () => SessionMcpTools.none,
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

/** A Codex app-server whose effective config has three servers. */
const codexServer = {
  request: vi.fn(async (method: string) => {
    if (method !== 'config/read') {
      throw new Error(`unexpected ${method}`)
    }
    return { config: { mcp_servers: { notes: {}, browser: {}, mail: {} } }, origins: {} }
  })
}

async function codexLaunch(sessionId: string) {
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

describe('a Codex chat with an MCP profile', () => {
  it("turns off every server the profile drops in the thread's config, and says what ran", async () => {
    noteChat('codex-1', 'codex', 'lean')
    const launch = await codexLaunch('codex-1')
    expect(launch.forkMcpProfile).toEqual({ sessionId: 'codex-1', profile: 'lean', named: true })
    await expect(forkMcpCodexProfileOff(codexServer, launch)).resolves.toEqual({
      'mcp_servers.browser.enabled': false,
      'mcp_servers.mail.enabled': false
    })
    const chat = await forkMcpChat('codex-1')
    expect(chat).toMatchObject({ provider: 'codex', supported: true })
    expect(chat?.last).toMatchObject({ profile: 'lean', applied: true, servers: ['notes'] })
  })

  it('"none" turns off every server', async () => {
    noteChat('codex-2', 'codex', 'none')
    const launch = await codexLaunch('codex-2')
    expect(Object.keys((await forkMcpCodexProfileOff(codexServer, launch)) ?? {})).toEqual([
      'mcp_servers.notes.enabled',
      'mcp_servers.browser.enabled',
      'mcp_servers.mail.enabled'
    ])
  })

  it('leaves a chat with no profile as stock', async () => {
    noteChat('codex-3', 'codex')
    const launch = await codexLaunch('codex-3')
    expect(launch.forkMcpProfile).toBeUndefined()
    await expect(forkMcpCodexProfileOff(codexServer, launch)).resolves.toBeNull()
  })

  it('refuses a named profile it cannot apply, and runs a default one as stock saying why', async () => {
    const unreadable = {
      request: vi.fn(async () => {
        throw new Error('gone')
      })
    }
    noteChat('codex-4', 'codex', 'lean')
    await expect(forkMcpCodexProfileOff(unreadable, await codexLaunch('codex-4'))).rejects.toThrow(
      /MCP profile "lean" cannot apply to this codex chat: .*could not read/
    )
    settings = { ...settings, forkMcpDefaultWorker: 'lean' }
    noteChat('codex-5', 'codex')
    const launch = await codexLaunch('codex-5')
    expect(launch.forkMcpProfile).toEqual({ sessionId: 'codex-5', profile: 'lean', named: false })
    await expect(forkMcpCodexProfileOff(unreadable, launch)).resolves.toBeNull()
    expect((await forkMcpChat('codex-5'))?.last).toMatchObject({
      applied: false,
      skipped: expect.stringContaining('could not read')
    })
  })
})

const server = (name: string): McpServer => ({ name, command: `/opt/${name}`, args: [], env: [] })

/** An ACP agent's real launch part, its program and version stood in. */
async function acpLaunch(spec: AcpLaunchSpec, sessionId: string) {
  const part = acpStructuredLaunchPart(spec, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read only for a resumed session; this one is new.
    savedSession: {} as never,
    resolveCommand: () => `/opt/${spec.agent}/bin/${spec.agent}`,
    probeVersion: async () => ({ status: 'ok', version: '99.0.0' }) as never,
    dataDirectory: join(root, 'data'),
    inheritedEnv: {}
  })
  const home = { variable: 'PI_CODING_AGENT_DIR', path: join(root, 'agent-home') }
  return (await part(basis(sessionId, spec.agent, home), identity(sessionId))).launch
}

describe('an ACP chat with an MCP profile', () => {
  const omp = acpLaunchSpecFor('omp')!
  const own = [server('notes'), server('browser')]
  const ompOwn: AcpLaunchSpec = { ...omp, ownMcpServers: async () => own }

  it("sends only the profile's servers at session start to an agent that loads only Orca's", async () => {
    noteChat('acp-1', 'omp', 'lean')
    const launch = await acpLaunch(ompOwn, 'acp-1')
    expect(launch.mcpServers?.map((one) => one.name)).toEqual(['notes'])
    expect((await forkMcpChat('acp-1'))?.last).toMatchObject({ applied: true, servers: ['notes'] })
    noteChat('acp-2', 'omp')
    expect((await acpLaunch(ompOwn, 'acp-2')).mcpServers?.map((one) => one.name)).toEqual([
      'notes',
      'browser'
    ])
  })

  it('refuses a named profile on an agent that loads its own config, never sending everything', async () => {
    const { ownMcpServers: _own, ...loadsItsOwn } = ompOwn
    noteChat('acp-3', 'omp', 'lean')
    await expect(acpLaunch(loadsItsOwn, 'acp-3')).rejects.toThrow(
      /MCP profile "lean" cannot apply to this omp chat: omp loads its own MCP config/
    )
  })

  it('refuses a named profile on a Muse or ZCode chat, whose launch is not ACP (v1.4.326)', async () => {
    const muse = museMspLaunchPart({ probeVersion: async () => ({ version: '99.0.0' }) })
    const home = { variable: 'XDG_DATA_HOME', path: join(root, 'agent-home') }
    const command = { agentCmdOverrides: { zcode: JSON.stringify(process.execPath) } }
    const starts: Record<string, (sessionId: string) => Promise<unknown>> = {
      muse: (id) => muse(basis(id, 'muse', home)),
      zcode: (id) =>
        zcodeStructuredLaunchPart()(
          { ...basis(id, 'zcode', home), commandSettings: () => command },
          {}
        )
    }
    for (const [agent, start] of Object.entries(starts)) {
      noteChat(`${agent}-1`, agent, 'lean')
      await expect(start(`${agent}-1`), agent).rejects.toThrow(
        `MCP profile "lean" cannot apply to this ${agent} chat`
      )
      noteChat(`${agent}-2`, agent)
      await expect(start(`${agent}-2`), agent).resolves.toBeTruthy()
    }
  })

  it("names the same agents at the call as the launch parts narrow (each ACP agent's ownMcpServers)", () => {
    // Upstream v1.4.296 gave antigravity an ownMcpServers that reads only its HTTP/SSE servers; agy
    // still loads its stdio servers itself, so a profile cannot narrow it.
    const partial = ['antigravity']
    const acpNarrowed = ACP_LAUNCH_SPECS.filter(
      (spec) => spec.ownMcpServers && !partial.includes(spec.agent)
    ).map((s) => s.agent)
    expect(FORK_MCP_PROFILE_CHAT_AGENTS).toEqual(['claude', 'codex', ...acpNarrowed])
  })
})

describe('the call that starts a chat', () => {
  const start = (method: string, params: Record<string, string>) =>
    withForkMcpLaunchScope({ request: { method, params } }, () => 'ran')

  it('takes a profile for Codex and an ACP agent that loads only Orca servers, and refuses others', () => {
    expect(start('agent.launch', { agent: 'codex', forkMcpProfile: 'lean' })).toBe('ran')
    expect(start('orchestration.workerStart', { agent: 'omp', forkMcpProfile: 'lean' })).toBe('ran')
    expect(() => start('agent.launch', { agent: 'cursor', forkMcpProfile: 'lean' })).toThrow(
      /cursor loads its own MCP config beside Orca's.*Nothing was started/
    )
    // A new workspace's startup agent is a terminal, which only Claude's narrows.
    expect(() =>
      start('worktree.create', { startupAgent: 'codex', forkMcpProfile: 'lean' })
    ).toThrow(/a codex terminal loads its own MCP config/)
  })
})
