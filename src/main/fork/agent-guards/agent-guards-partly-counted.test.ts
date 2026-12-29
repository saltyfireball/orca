// BAD-2135: a cap never looks as if it holds when some of the spend under it has no price. The real
// ledger, engine, scopes and list text; only the chat host is left out.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { formatGuardsList } from '../../../cli/fork/guards-handlers'
import { formatGoals } from '../../../cli/fork/goal-loop-handlers'
import type { ForkUsageLedgerSettings } from '../../../shared/fork/usage-ledger'
import { readAgentGuardSettings } from '../../../shared/fork/agent-guards'
import { readGoalLoopSettings, type GoalRecord } from '../../../shared/fork/goal-loop'
import { goalRow } from '../goal-loop/goal-rows'
import { assistantFrame } from '../usage-ledger/usage-ledger-fixtures'
import {
  forkUsageLedgerData,
  forkUsageLedgerObserveClaudeEvent,
  installForkUsageLedgerService
} from '../usage-ledger/usage-ledger-service'
import { AgentGuardEngine } from './agent-guards-engine'
import { buildRunIndex } from './agent-guards-run-index'
import {
  agentGuardAutomationLimits,
  agentGuardList,
  agentGuardSpendOf,
  configureAgentGuardScopes
} from './agent-guards-scopes'

const NO_PRICE = 'house-model'
const prices: ForkUsageLedgerSettings = {}
let dir: string
let flush: () => void

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-partly-counted-'))
  delete prices.forkUsagePrices
  flush = installForkUsageLedgerService({
    filePath: join(dir, 'ledger.json'),
    readSettings: () => prices,
    chatMeta: () => undefined
  })
})
afterEach(() => {
  flush()
  rmSync(dir, { recursive: true, force: true })
})

const call = (sessionId: string, id: string, model?: string): void =>
  forkUsageLedgerObserveClaudeEvent({
    type: 'message',
    sessionId,
    message: assistantFrame({ id, input: 100_000, ...(model ? { model } : {}) })
  })

const meta = { kind: 'chat' as const, agent: 'claude', title: 'Demo', worktreeId: null }

function boot(settings: Record<string, unknown>, members: string[] = []) {
  const guardSettings = () => readAgentGuardSettings({ forkAgentGuardLoop: false, ...settings })
  // ast-grep-ignore: test-no-wall-clock -- the run must fall in the cap window the guards read from their own clock.
  const ranAt = Date.now()
  configureAgentGuardScopes({
    settings: guardSettings,
    store: () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caps read only its id and name.
      listAutomations: () => [{ id: 'auto', name: 'Nightly' } as never],
      listAutomationRuns: () => [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caps read only these run fields.
        { createdAt: ranAt, dispatchedAt: null, chatSessionId: 'mixed', usage: null } as never
      ]
    })
  })
  const engine = new AgentGuardEngine({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the engine asks only chatInTurn here.
    ports: { chatInTurn: () => false } as never,
    records: new Map(),
    save: async () => {},
    now: Date.now,
    settings: guardSettings,
    spend: agentGuardSpendOf,
    run: (id) =>
      buildRunIndex(forkUsageLedgerData()!, new Set(members), (each) =>
        each === 'worker' ? 'mixed' : undefined
      ).get(id) ?? null,
    automationLimits: agentGuardAutomationLimits,
    notify: () => {},
    changed: () => {},
    startedAt: 0
  })
  return engine
}

it('marks a capped chat with one priced turn and one with no price, until a price is set', () => {
  const engine = boot({ forkAgentGuardSpendCapUsd: 50, forkAgentGuardSpendCapScope: 'all' })
  call('mixed', 'm1')
  call('mixed', 'm2', NO_PRICE)
  call('priced', 'm3')
  engine.noteMeta('mixed', meta)
  engine.noteMeta('priced', meta)
  const line = (id: string) =>
    formatGuardsList(agentGuardList(engine))
      .split('\n')
      .find((row) => row.startsWith(id))
  expect(line('mixed')).toContain('chat $0.30/$50.00 (partly counted)')
  expect(line('priced')).toMatch(/chat \$0\.30\/\$50\.00$/)

  prices.forkUsagePrices = { [NO_PRICE]: { input: 2, output: 0, cacheRead: 0, cacheWrite: 0 } }
  expect(line('mixed')).toMatch(/chat \$0\.50\/\$50\.00$/)
})

it('puts the same mark on the Run cap, the automation caps and a goal budget', async () => {
  const engine = boot(
    { forkAgentGuardRunCapUsd: 50, forkAutomationCapRunUsd: 20, forkAutomationCapDayUsd: 30 },
    ['mixed', 'worker']
  )
  call('mixed', 'm1')
  call('mixed', 'm2', NO_PRICE)
  call('worker', 'm3')
  await engine.noteAutomation('mixed', 'chat', 'auto')
  const limits = (id: string) =>
    engine.caps.of(id).limits.map(({ scope, partial }) => [scope, partial])
  expect(limits('mixed')).toEqual([
    ['run', true],
    ['automation-run', true],
    ['automation-day', true]
  ])
  // The worker's own spend is priced; the Run it is in is not.
  expect(limits('worker')).toEqual([['run', true]])
  const auto = formatGuardsList(agentGuardList(engine))
    .split('\n')
    .find((row) => row.startsWith('auto'))
  expect(auto).toContain('$20.00 (partly counted)')
  expect(auto).toContain('$0.30/$30.00 (partly counted)')

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: goalRow reads only these fields.
  const goal = {
    id: 'mixed',
    kind: 'chat',
    agent: 'claude',
    title: 'Demo',
    until: { kind: 'cmd', command: 'true' },
    status: 'active',
    rounds: 0,
    maxRounds: 0,
    budgetUsd: 9,
    baselineUsd: 0,
    createdAt: 0
  } as unknown as GoalRecord
  const row = goalRow(goal, readGoalLoopSettings(undefined), {
    spentTotalUsd: (id) => agentGuardSpendOf(id).totalUsd,
    spendPartial: (id) => agentGuardSpendOf(id).partial === true
  })
  expect(formatGoals({ enabled: true, goals: [row] })).toContain('$0.30/$9.00 (partly counted')
})
