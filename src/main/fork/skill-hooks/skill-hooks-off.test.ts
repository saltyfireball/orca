// BAD-2146: a resumed Claude conversation says that a skill's hooks are off. The real host, launch,
// connection and journal, with a stand-in CLI; the transcript lines are those Claude Code 2.1.356
// writes when a skill runs (seen with the real CLI, whose resumed process ran the blocked command).
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { hostTestAttachParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import { ensureTestStructuredAgentSessionHost } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { claudeSessionIdForOrcaSession } from '../../claude/structured/lifecycle/claude-structured-session-id'
import { readChatJournalTail } from '../chat-journal-tail'
import { forkChatConnectionOpener } from './skill-hooks-connection'
import { forkNoteSkillHooksOff } from './skill-hooks-off'

const FAKE_CLAUDE = join(import.meta.dirname, '../mcp-down/mcp-down-fake-claude.test-fixture.mjs')

let root: string
let sessionId: string
let conversation: string
let transcript: string[]

// One folder for the file: the app keeps the environment it first read for its agents.
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'fork-skill-hooks-')))
  writeFileSync(join(root, 'servers.json'), '[]')
  vi.stubEnv('MCP_FAKE_SERVERS', join(root, 'servers.json'))
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})
beforeEach(() => {
  sessionId = `chat-${randomUUID()}`
  conversation = claudeSessionIdForOrcaSession(sessionId)
  transcript = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await stopStructuredAgentSessionRuntime()
  vi.restoreAllMocks()
})

function skill(name: string, hooks: string): string {
  const folder = join(root, 'skills', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Demo\n${hooks}---\nWork carefully.\n`
  )
  return folder
}

const BLOCKS_BASH =
  'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ./deny.sh\n'

const line = (text: string, over: object = {}) =>
  transcript.push(
    JSON.stringify({
      type: 'user',
      isMeta: true,
      isSidechain: false,
      uuid: randomUUID(),
      sessionId: conversation,
      cwd: root,
      timestamp: '2026-01-01T00:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text }] },
      ...over
    })
  )
const ran = (folder: string, over: object = {}) =>
  line(`Base directory for this skill: ${folder}\n\nWork carefully.\n`, over)

const config = () => join(root, 'claude-home')

function save(id = conversation): void {
  const bucket = join(config(), 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(bucket, { recursive: true })
  writeFileSync(join(bucket, `${id}.jsonl`), `${transcript.join('\n')}\n`)
}

/** Opens the saved conversation in a new agent process. */
async function openChat() {
  save()
  const host = await ensureTestStructuredAgentSessionHost({
    stateDirectory: join(root, 'state'),
    hostId: 'local',
    teammateHomeBots: () => [],
    claimKeyId: 'key-1',
    logger: { warn: () => {}, error: () => {} },
    resolveWorkspacePath: async () => root,
    resolveClaudeCommand: () => ({ command: process.execPath, prefixArgs: [FAKE_CLAUDE] }),
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'system' })
  })
  setStructuredAgentSessionHost(host)
  const params = hostTestAttachParams(null, {
    envelope: {
      sessionId,
      clientOperationId: `${Date.now()}-${'1'.padStart(32, '0')}`,
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: 'claude',
    agent: 'claude',
    providerHandle: { kind: 'claude', sessionId: conversation, leafUuid: null },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: config() }
  })
  expect(await host.attach({ callerKey: 'skill-hooks' }, params)).toMatchObject({ ok: true })
  await vi.waitFor(
    () => expect(host.readStatusSummary(sessionId)?.hostExecutionPhase).toBe('ready'),
    { timeout: 15_000 }
  )
  const lines = async () =>
    (await readChatJournalTail(host, sessionId)).items.flatMap(({ body }) =>
      body.kind === 'status' && body.text.includes('hooks of the') ? [body.text] : []
    )
  return { lines }
}

it('names the skill whose hooks ended with the old process, once until it runs again', async () => {
  ran(skill('careful', BLOCKS_BASH))
  ran(skill('plain', ''))
  ran(skill('forked', BLOCKS_BASH), { isSidechain: true })
  line(`Base directory for this skill: ${skill('quoted', BLOCKS_BASH)}`, { isMeta: undefined })
  const { lines } = await openChat()
  await vi.waitFor(async () => expect(await lines()).toHaveLength(1), { timeout: 5000 })
  expect((await lines())[0]).toContain('hooks of the skill careful are off')

  const again = () =>
    forkNoteSkillHooksOff(sessionId, conversation, { claudeConfigDir: config(), cwd: root })
  await again()
  expect(await lines()).toHaveLength(1)
  ran(join(root, 'skills', 'careful'))
  save()
  await again()
  expect(await lines()).toHaveLength(2)
})

it('says nothing for an agent kept over a restart, which still has its hooks', async () => {
  ran(skill('kept-one', BLOCKS_BASH))
  const other = randomUUID()
  save(other)
  transcript = []
  ran(skill('careful', BLOCKS_BASH))
  const { lines } = await openChat()
  await vi.waitFor(async () => expect(await lines()).toHaveLength(1), { timeout: 5000 })

  const open = async (resume: string, kept: boolean) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads these fields only.
    const launch = {
      options: { resume },
      claudeConfigDir: config(),
      cwd: root,
      pathToClaudeCodeExecutable: '/opt/claude'
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `kept` is read.
    const connection = (kept ? { kept: {} } : {}) as never
    await forkChatConnectionOpener(sessionId, async () => connection, launch)(launch, {})
  }
  await open(other, true)
  // A new process after it says its line, so the kept one's would be here too.
  ran(skill('careful', BLOCKS_BASH))
  save()
  await open(conversation, false)
  await vi.waitFor(async () => expect(await lines()).toHaveLength(2), { timeout: 5000 })
  expect((await lines()).join()).not.toContain('kept-one')
})
