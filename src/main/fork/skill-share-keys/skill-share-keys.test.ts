// BAD-2264: `orca skills share` through the real CLI handler, the real dispatcher with its error mapping,
// the real skills.share method with its discovery, and the real bundle archive. Only the socket and the
// cloud are stood in: a reply crosses as JSON, and the cloud keeps what it was sent.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAIRING_AGENT_ENV_MARKERS } from '#shared/fork/pairing-person'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { reportCliError } from '../../../cli/output/cli-error'
import { RuntimeRpcFailureError } from '../../../cli/runtime/connection/types'
import { SKILL_SHARING_HANDLERS } from '../../../cli/skills/skill-sharing'
import { RuntimeSkillCommands } from '../../runtime/integrations/skill/runtime-skill-command-surface'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { SKILLS_SHARE_METHOD } from '../../runtime/rpc/methods/skills/skills-share-method'
import { extractSkillBundleArchive } from '../../skills/bundle-archive/skill-bundle-extraction'
import type { SkillCloudService } from '../../skills/cloud/skill-cloud-package-service'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'

const confirm = vi.hoisted((): { answer: boolean | undefined; asked: string[] } => ({
  answer: undefined,
  asked: []
}))
vi.mock('../../../cli/plugins/dev-watch/plugin-dev-watch-approval', () => ({
  // Undefined away from a terminal, as the real one is.
  pluginDevWatchConfirmFor: () =>
    confirm.answer === undefined
      ? undefined
      : async (question: string) => (confirm.asked.push(question), confirm.answer)
}))

// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')
const CLI_PID = 5000

let dir = ''
let sent: string[][] = []
let agentProcess = false

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-skill-share-keys-'))
  sent = []
  agentProcess = false
  confirm.answer = undefined
  confirm.asked = []
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_CLI_CWD']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  // The CLI below a terminal program, or below an agent.
  setForkCallerProcessRead(async (pid) => {
    if (pid === CLI_PID) {
      return { ppid: 4000, command: 'node orca skills share' }
    }
    return pid === 4000
      ? { ppid: 1, command: agentProcess ? 'claude' : '/usr/libexec/gnome-terminal-server' }
      : null
  }, 'linux')
})
afterEach(() => {
  setForkCallerProcessRead(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function skill(files: Record<string, string>): void {
  const all = {
    'SKILL.md': '---\nname: sample-deploy\ndescription: Deploys\n---\n\n# Hi\n',
    ...files
  }
  for (const [path, text] of Object.entries(all)) {
    const file = join(dir, 'repo/.claude/skills/sample-deploy', path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
}

function host() {
  const commands = new RuntimeSkillCommands(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sharing reads only these.
    {
      getSettings: () => ({ agentSkillSharingEnabled: true }),
      getUserDataPath: () => join(dir, 'data')
    } as never
  )
  const cloud = {
    publishingServerName: () => undefined,
    findOwnedPackageId: async () => ({ status: 'ok', value: null }),
    publishVersion: async (input: { archivePath: string }) => {
      const { manifest } = await extractSkillBundleArchive({
        archivePath: input.archivePath,
        destinationDirectory: join(dir, `sent-${sent.length}`)
      })
      sent.push(manifest.skills.flatMap(({ files }) => files.map(({ path }) => path)))
      return { status: 'ok', value: { packageId: 'p', versionId: 'v', name: 'sample' } }
    },
    createShare: async () => ({
      status: 'ok',
      value: { id: 's', url: 'https://share.example.test/s' }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these calls are made.
  commands.setSkillCloudService(cloud as unknown as SkillCloudService)
  return commands
}

async function share(flags: Record<string, true> = {}): Promise<void> {
  const commands = host()
  const runtime = new OrcaRuntimeService()
  Object.defineProperties(runtime, {
    assertAgentSkillSharingAllowed: { value: () => commands.assertAgentSkillSharingAllowed() },
    resolveSkillDiscoveryProviderRoots: { value: async () => ({}) },
    publishDiscoveredSkillsFromAgent: {
      value: commands.publishDiscoveredSkillsFromAgent.bind(commands)
    }
  })
  vi.spyOn(runtime.parts.catalog, 'listRepos').mockReturnValue([])
  const dispatcher = new RpcDispatcher({ runtime, methods: [SKILLS_SHARE_METHOD] })
  const call = async (method: string, params: unknown) => {
    if (method === 'settings.get') {
      return { result: { settings: { agentSkillSharingEnabled: true } } }
    }
    const reply = await dispatcher.dispatch(
      { id: '1', authToken: 't', method, params },
      {
        caller: { kind: 'local-cli' },
        forkSocketCallerPid: CLI_PID,
        forkSocketPeerPid: async () => CLI_PID
      }
    )
    const received = JSON.parse(JSON.stringify(reply))
    if (!received.ok) {
      throw new RuntimeRpcFailureError(received)
    }
    return received
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these.
  await SKILL_SHARING_HANDLERS['skills share']!({
    flags: new Map<string, string | true>([
      ['skill', 'sample-deploy'],
      ['bundle-name', 'sample'],
      ...Object.entries(flags)
    ]),
    client: { call, isRemote: false },
    cwd: join(dir, 'repo'),
    json: false
  } as unknown as HandlerContext)
}

const HOLDS_KEY = { 'scripts/run.sh': `#!/bin/sh\n\nexport T=${KEY}\n` }

describe('orca skills share of a skill with a key in it', () => {
  it('refuses an agent, naming the file and line and not the value', async () => {
    skill(HOLDS_KEY)
    vi.stubEnv('CLAUDECODE', '1')
    // An agent in a terminal pane has a terminal too; it is still not asked.
    confirm.answer = true
    const refusal = await share().catch((error: unknown) => error)
    expect(refusal).toMatchObject({
      code: 'agent_skill_holds_key',
      message: expect.stringContaining('sample-deploy/scripts/run.sh line 3 (GitHub token)')
    })
    expect(JSON.stringify(refusal) + String(refusal)).not.toContain(KEY)
    expect(confirm.asked).toEqual([])
    expect(sent).toEqual([])
    vi.mocked(console.log).mockClear()
    reportCliError(refusal, true)
    const answer = String(vi.mocked(console.log).mock.calls[0]?.[0])
    expect(answer).not.toContain(KEY)
    expect(JSON.parse(answer)).toMatchObject({
      ok: false,
      error: {
        code: 'agent_skill_holds_key',
        data: {
          lines: 'sample-deploy/scripts/run.sh line 3 (GitHub token)',
          nextSteps: [
            expect.stringContaining('Take the value out of the file'),
            expect.stringContaining('Only a person can share it as it is')
          ]
        }
      }
    })
  })

  it('shows a person the line, and goes on only on yes', async () => {
    skill(HOLDS_KEY)
    confirm.answer = false
    await expect(share()).rejects.toMatchObject({ code: 'agent_skill_holds_key' })
    expect(sent).toEqual([])
    expect(confirm.asked[0]).toContain('sample-deploy/scripts/run.sh line 3 (GitHub token)')
    expect(confirm.asked[0]).not.toContain(KEY)
    confirm.answer = true
    await share()
    expect(sent).toEqual([['SKILL.md', 'scripts/run.sh']])
  })

  it('refuses the yes of an agent that hides what it is', async () => {
    skill(HOLDS_KEY)
    confirm.answer = true
    agentProcess = true
    await expect(share()).rejects.toThrow('only a person can share')
    expect(sent).toEqual([])
  })

  it('leaves .env files out, and lets only a person add them', async () => {
    skill({ '.env': `T=${KEY}\n`, 'conf/.env.local': 'A=1\n', '.env.example': 'T=<token>\n' })
    await share()
    expect(sent).toEqual([['.env.example', 'SKILL.md']])
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(
      'Left out: sample-deploy/.env, sample-deploy/conf/.env.local'
    )
    confirm.answer = true
    await share({ 'include-env-files': true })
    expect(confirm.asked).toEqual([expect.stringContaining('sample-deploy/.env line 1')])
    expect(sent[1]).toEqual(['.env', '.env.example', 'SKILL.md', 'conf/.env.local'])
    vi.stubEnv('CLAUDECODE', '1')
    await expect(share({ 'include-env-files': true })).rejects.toThrow('Only a person')
    expect(sent).toHaveLength(2)
  })

  it('shares a clean skill with no question', async () => {
    skill({
      'notes.md': 'Set API_TOKEN=<token> first. See 3a57ac5fcbf6a8858881f9ff0852bb8c20bc6289.\n'
    })
    vi.stubEnv('CLAUDECODE', '1')
    await share()
    expect(sent).toEqual([['SKILL.md', 'notes.md']])
  })
})
