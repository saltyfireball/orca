// BAD-2109: a chat a guard paused or at a spend cap gets no prompt suggestion, and what a
// suggestion costs counts as the chat's. The path under test is the real one: the settings gates,
// the suggestion controller and its runner, the guard service, the usage ledger. Only the CLI the
// suggestion runs (a script that prints what the real one prints) and the chat's journal are faked.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

const state = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => state.dataDir
}))

let dir: string
const calls = () => join(dir, 'calls.txt')
const runs = (): number =>
  existsSync(calls()) ? readFileSync(calls(), 'utf8').trim().split('\n').length : 0

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-suggestion-spend-'))
  state.dataDir = dir
  vi.resetModules()
  vi.stubEnv('VITEST', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

/** One million input tokens of a priced model, reported only when the run was asked for usage. */
const CLI = `
import { appendFileSync } from 'node:fs'
const [log, agent, ...args] = process.argv.slice(2)
if (args.includes('mcp')) {
  console.log('[]')
  process.exit(0)
}
appendFileSync(log, agent + '\\n')
process.stdin.resume()
process.stdin.on('end', () => {
  const text = 'run the tests'
  if (agent === 'claude' && args.lastIndexOf('json') > args.lastIndexOf('text')) {
    const tokens = { inputTokens: 1000000, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
    console.log(JSON.stringify({ type: 'result', is_error: false, result: text, usage: {}, modelUsage: { 'claude-haiku-4-5': tokens } }))
  } else if (agent === 'codex' && args.includes('--json')) {
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 't' }))
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }))
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000000, cached_input_tokens: 0, output_tokens: 0 } }))
  } else {
    console.log(text)
  }
})
`

type Predictor = 'claude' | 'codex' | 'opencode'

async function boot(options: { capUsd: number; predictor: Predictor }) {
  const script = join(dir, 'agent.mjs')
  writeFileSync(script, CLI)
  const command = [process.execPath, script, calls(), options.predictor]
    .map((word) => `"${word}"`)
    .join(' ')
  const { getDefaultSettings } = await import('../../../shared/orca-profiles/constants')
  const settings: GlobalSettings = {
    ...getDefaultSettings(homedir()),
    nativeChatPromptSuggestions: true,
    nativeChatPromptSuggestionsFallback: true,
    nativeChatPromptSuggestionPredictor: {
      mode: 'agent',
      agentId: options.predictor,
      ...(options.predictor === 'codex' ? { model: 'gpt-5' } : {})
    },
    agentCmdOverrides: { [options.predictor]: command },
    forkAgentGuardSpendCapUsd: options.capUsd,
    forkAgentGuardSpendCapScope: 'all'
  }
  const ledger = await import('../usage-ledger/usage-ledger-service')
  ledger.installForkUsageLedgerService({
    filePath: join(dir, 'ledger.json'),
    readSettings: () => settings,
    chatMeta: () => undefined
  })
  const guards = await import('../agent-guards/agent-guards-service')
  const holds = await import('../agent-guards/agent-guards-holds')
  const runtime = {
    requireStore: () => ({ getSettings: () => settings }),
    getWorktreePs: async () => ({ worktrees: [] }),
    getTerminalHandleForPaneKey: () => null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these
  guards.startForkAgentGuards(runtime as never)
  await vi.waitFor(() => expect(holds.forkAgentGuardHoldsRead()).toBe(true), { timeout: 10_000 })

  const { structuredAgentSettingGates } =
    await import('../../runtime/agent-session/launch/structured-agent-setting-gates')
  const { createHostSidecarPromptSuggestions } =
    await import('../../native-chat/prompt-suggestions/structured-prompt-suggestion-host-factory')
  const publish = vi.fn()
  const record = {
    sessionId: 'chat-1',
    provider: 'copilot',
    accountHome: null,
    location: { workspaceId: 'ws-1', executionHostId: 'local', wslDistro: null }
  }
  const hook = createHostSidecarPromptSuggestions(
    {
      ...structuredAgentSettingGates(() => settings),
      resolveWorkspacePath: async () => dir
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these fields are read
    { getRecord: () => record as never },
    {},
    () => ({ hasChildWorkOpen: () => false, publishPromptSuggestion: publish })
  )!
  hook.interestChanged('chat-1', true)
  return {
    ledger,
    publish,
    settings,
    record,
    /** One finished turn of the open chat; resolves once its suggestion showed or was given up. */
    turn: async (id: string) => {
      const before = publish.mock.calls.length
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only these
      hook.observeCommit('chat-1', journal() as never, commit(id) as never)
      await vi
        .waitFor(() => expect(publish.mock.calls.length).toBeGreaterThan(before), {
          timeout: 20_000
        })
        .catch(() => undefined)
    },
    /** A finished turn, and whether a suggestion was begun: that reads the journal at once. */
    begins: async (id: string) => {
      const chat = journal()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only these
      hook.observeCommit('chat-1', chat as never, commit(id) as never)
      await new Promise((resolve) => setImmediate(resolve))
      return chat.reads.statusState.mock.calls.length > 0
    }
  }
}

const message = (role: string, text: string) => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})
const item = (itemId: string, sequence: number, body: unknown) => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: 100 + sequence,
  body
})
const journal = () => ({
  reads: {
    statusState: vi.fn(async () => ({ pendingPromptIds: [] })),
    runningTurn: async () => null,
    itemBody: async () => message('user', 'fix the bug'),
    threadGoalSource: async () => ({ goal: null }),
    continuationContext: async () => ({
      cursor: { epoch: 'e1', sequence: 2 },
      items: [
        item('u1', 1, message('user', 'fix the bug')),
        item('a1', 2, message('assistant', 'Fixed it.'))
      ],
      submissions: [],
      continued: [],
      truncated: false
    })
  }
})
const commit = (turnId: string) => ({
  publication: {
    items: [
      item(`turn-${turnId}`, 3, { kind: 'turn', turnId, state: 'completed', userItemId: 'u1' })
    ]
  }
})

describe.each([
  ['claude', 'claude-haiku-4-5'],
  ['codex', 'gpt-5']
] as const)('a suggestion made by %s', (predictor, model) => {
  // Loads the whole runtime afresh and starts real processes.
  it(
    'counts toward the cap of its chat, and a chat at its cap gets no more',
    async () => {
      const { ledger, publish, turn, begins } = await boot({ capUsd: 1.5, predictor })
      const counted = () => {
        const chat = ledger.forkUsageLedgerData()?.chats['chat-1']
        return { chat, cell: Object.values(chat?.days ?? {})[0]?.[model] }
      }
      await turn('t1')
      expect(publish).toHaveBeenLastCalledWith('chat-1', {
        id: 'sidecar:t1',
        text: 'run the tests'
      })
      expect(counted().chat).toMatchObject({ agent: 'copilot', uncounted: true })
      expect(counted().cell).toMatchObject({ calls: 1, tokens: { inputTokens: 1_000_000 } })
      // The second takes the chat past its cap, so it is counted and not shown.
      expect(await begins('t2')).toBe(true)
      await vi.waitFor(() => expect(counted().cell?.calls).toBe(2), { timeout: 20_000 })
      expect(await begins('t3')).toBe(false)
      expect(runs()).toBe(2)
      expect(publish).toHaveBeenCalledTimes(1)
    },
    SLOW
  )
})

// Loads the whole runtime afresh and starts real processes.
it(
  'a chat a guard paused gets no suggestion',
  async () => {
    // Far ahead, so the record is not dropped as an old one.
    const at = Date.UTC(2100, 0, 1)
    const paused = { reason: 'loop', at }
    const agent = { kind: 'chat', agent: 'copilot', title: '', worktreeId: null, at }
    writeFileSync(
      join(dir, 'fork-agent-guards.json'),
      JSON.stringify({ version: 1, agents: { 'chat-1': { ...agent, paused } } })
    )
    const { begins } = await boot({ capUsd: 0, predictor: 'claude' })
    expect(await begins('t1')).toBe(false)
  },
  SLOW
)

// Loads the whole runtime afresh and starts real processes.
it(
  'a predictor that reports no usage serves a chat with no cap, never a capped one',
  async () => {
    const suggest = async (capUsd: number) => {
      vi.resetModules()
      const { settings, record } = await boot({ capUsd, predictor: 'opencode' })
      const { runSidecarPromptSuggestion } =
        await import('../../native-chat/prompt-suggestions/prompt-suggestion-sidecar-runner')
      await runSidecarPromptSuggestion({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these fields are read
        record: record as never,
        cwd: dir,
        conversationStateXml: '<state />',
        lastUserPrompt: 'fix the bug',
        predictor: settings.nativeChatPromptSuggestionPredictor,
        settings
      })
      return runs()
    }
    const uncapped = await suggest(0)
    expect(uncapped).toBeGreaterThan(0)
    expect(await suggest(5)).toBe(uncapped)
  },
  SLOW
)
