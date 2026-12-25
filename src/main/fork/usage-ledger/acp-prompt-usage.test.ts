// BAD-2129: a GitHub Copilot chat's tokens reach the ledger, the caps and the CLI's words. The path
// under test is the real one: Copilot's launch spec, the ACP handshake and turns, the ledger and the
// guard service. The agent is scripted; its answers carry the totals Copilot CLI 1.0.129 gave over
// --acp (running totals per process, cached tokens inside input). Only the chat's model is stubbed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dataDir: '', model: 'claude-sonnet-4.5' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => state.dataDir
}))
vi.mock(
  '../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => ({
      readStatusSummary: () => ({ model: state.model }),
      deps: { store: { getRecord: () => ({ provider: 'copilot' }) } }
    })
  })
)

beforeEach(() => {
  state.dataDir = mkdtempSync(join(tmpdir(), 'orca-copilot-usage-'))
  state.model = 'claude-sonnet-4.5'
  vi.resetModules()
  vi.stubEnv('VITEST', '')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  const { removeScriptedAcpRunFolders } =
    await import('../../acp/session/testing/acp-scripted-run.test-fixture')
  await removeScriptedAcpRunFolders()
  rmSync(state.dataDir, { recursive: true, force: true })
})

async function boot() {
  const ledger = await import('./usage-ledger-service')
  ledger.installForkUsageLedgerService({
    filePath: join(state.dataDir, 'ledger.json'),
    readSettings: () => undefined,
    chatMeta: () => undefined
  })
  const guards = await import('../agent-guards/agent-guards-service')
  const runtime = {
    requireStore: () => ({ getSettings: () => ({ forkAgentGuardLoop: false }) }),
    getWorktreePs: async () => ({ worktrees: [] }),
    getTerminalHandleForPaneKey: () => null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these
  guards.startForkAgentGuards(runtime as never)
  await vi.waitFor(() => expect(guards.forkAgentGuardEngine()).not.toBeNull(), { timeout: 20_000 })
  const { FORK_GUARDS_HANDLERS, formatGuardsList } =
    await import('../../../cli/fork/guards-handlers')
  return {
    tokens: () => {
      const days = Object.values(ledger.forkUsageLedgerData()?.chats['chat-1']?.days ?? {})
      return days[0] ?? null
    },
    /** A Copilot process of the chat, answering each prompt with these totals (or none). */
    async process() {
      const { COPILOT_LAUNCH_SPEC } = await import('../../copilot/copilot-acp-launch-spec')
      const { acquireScriptedAcpRun } =
        await import('../../acp/session/testing/acp-scripted-run.test-fixture')
      const { session, agent } = await acquireScriptedAcpRun({
        toolFree: false,
        spec: COPILOT_LAUNCH_SPEC
      })
      let sent = 0
      return async (usage?: Record<string, number>) => {
        const read = () => JSON.stringify(ledger.forkUsageLedgerData())
        const before = read()
        sent += 1
        session.turns?.dispatch(
          {
            clientMessageId: `message-${sent}`,
            prompt: [{ type: 'text', text: 'go' }],
            requestedAt: sent
          },
          'steer'
        )
        const prompts = () => agent.frames.filter((frame) => frame.method === 'session/prompt')
        await vi.waitFor(() => expect(prompts()).toHaveLength(sent))
        agent.reply(prompts()[sent - 1], { stopReason: 'end_turn', ...(usage ? { usage } : {}) })
        await vi.waitFor(() => expect(read()).not.toBe(before))
      }
    },
    /** `orca guards cap chat-1 5`, then `orca guards list`, as their users read them. */
    async cap() {
      const said: string[] = []
      const log = vi
        .spyOn(console, 'log')
        .mockImplementation((line) => void said.push(String(line)))
      const client = {
        call: async () => ({ result: await guards.forkAgentGuardSetCap('chat-1', 5) })
      }
      const flags = new Map<string, string>([
        ['id', 'chat-1'],
        ['usd', '5']
      ])
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these
      await FORK_GUARDS_HANDLERS['guards cap']({ client, flags, json: false } as never)
      log.mockRestore()
      guards.forkAgentGuardEngine()?.noteMeta('chat-1', {
        kind: 'chat',
        agent: 'copilot',
        title: 'A chat',
        worktreeId: null
      })
      return { said: said.join('\n'), list: formatGuardsList(guards.forkAgentGuardList()) }
    }
  }
}

const first = {
  inputTokens: 1000,
  outputTokens: 50,
  totalTokens: 1050,
  cachedReadTokens: 400,
  cachedWriteTokens: 0
}
const second = { ...first, inputTokens: 2500, outputTokens: 80, cachedReadTokens: 1300 }

// Loads the whole runtime afresh.
it('counts the growth of its totals, from zero again in a new process', async () => {
  const { tokens, process, cap } = await boot()
  const prompt = await process()
  await prompt(first)
  await prompt(second)
  expect(tokens()?.['claude-sonnet-4.5'].tokens).toMatchObject({
    inputTokens: 1200,
    cacheReadTokens: 1300,
    outputTokens: 80
  })
  // The new process's first total is above the last one: a baseline kept from before would lose it.
  const resumed = await process()
  await resumed({ ...second, inputTokens: 4000, cachedReadTokens: 2000, outputTokens: 100 })
  expect(tokens()?.['claude-sonnet-4.5'].tokens).toMatchObject({
    inputTokens: 3200,
    cacheReadTokens: 3300,
    outputTokens: 180
  })
  // 3200 at $3, 3300 at $0.30 and 180 at $15 per million: $0.0133.
  const { agentGuardSpendOf } = await import('../agent-guards/agent-guards-scopes')
  expect(agentGuardSpendOf('chat-1').totalUsd).toBeCloseTo(0.01329, 5)
  const { said, list } = await cap()
  expect(said).toBe('chat-1: capped at $5.00 ($0.00 spent since)')
  expect(list).toContain('capped chat $0.00/$5.00')
}, 60_000)

// Loads the whole runtime afresh.
it.each([
  ['a model with no price', 'auto', first],
  ['an answer with no usage', 'claude-sonnet-4.5', undefined]
])(
  'says not counted and shows no zero spend for %s',
  async (_what, model, usage) => {
    state.model = model
    const { process, cap } = await boot()
    const prompt = await process()
    await prompt(usage)
    const { said, list } = await cap()
    expect(said).toBe(
      'chat-1: capped at $5.00 (not counted: the spend of this agent is not known, so the cap cannot stop it)'
    )
    expect(list).toContain('capped chat not counted/$5.00')
    expect(list).not.toContain('$0.00')
  },
  60_000
)

// Loads the whole runtime afresh.
it('goes on from the saved totals when Orca reattached to the process it left running', async () => {
  const { tokens, process } = await boot()
  await (
    await process()
  )(first)
  const { forkAcpPromptUsage } = await import('./acp-prompt-usage')
  const { COPILOT_LAUNCH_SPEC } = await import('../../copilot/copilot-acp-launch-spec')
  const reattached = { sessionId: 'chat-1', connection: { kept: {} } }
  forkAcpPromptUsage(COPILOT_LAUNCH_SPEC, reattached).onPromptResult?.({
    stopReason: 'end_turn',
    usage: second
  })
  expect(tokens()?.['claude-sonnet-4.5'].tokens).toMatchObject({
    inputTokens: 1200,
    cacheReadTokens: 1300,
    outputTokens: 80
  })
}, 60_000)
