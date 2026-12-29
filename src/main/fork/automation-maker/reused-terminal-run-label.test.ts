// BAD-1913: a terminal agent automation that reuses its session types the same Orca line a reused
// chat gets (BAD-1859), naming the automation and its maker. Through the real terminal launch and
// reuse path; only the PTY write (deliverTerminalAgentLaunchPrompt) and the Codex pane registry are
// stubbed. A slash command prompt and a fresh launch are typed as saved.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Repo } from '../../../shared/repository/repo-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationRepoRunTarget } from '../../automations/ownership/run-target-resolution'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import { launchAutomationTerminalAgent } from '../../automations/launch/automation-terminal-launch'
import { withFlatParts } from '../flat-runtime.test-fixture'

const typed = vi.hoisted(() => [] as string[])

vi.mock('../../codex/configuration/homes/codex-pane-account-registry', () => ({
  readCodexPaneAccount: async () => undefined
}))

vi.mock('../../runtime/rpc/methods/agent-launch/agent-launch-terminal-prompt', () => ({
  deliverTerminalAgentLaunchPrompt: async (args: { text: string }) => {
    typed.push(args.text)
    return true
  }
}))

const repo: Repo = {
  id: 'r1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#fff',
  addedAt: 1,
  connectionId: null
}
const target: AutomationRepoRunTarget = { ok: true, cwd: repo.path, repo }
const NOW = 1_700_000_000_000

function previousRun(): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these run fields.
  return {
    id: 'run-prev',
    automationId: 'auto-1',
    workspaceId: 'r1::wt1',
    status: 'completed',
    terminalSessionId: 'tab-1',
    terminalPaneKey: 'pane-1',
    terminalPtyId: 'pty-1',
    createdAt: 1,
    startedAt: 1,
    dispatchedAt: 100
  } as AutomationRun
}

function runtime() {
  return withFlatParts({
    resolveManagedTerminalWorkspaceTarget: async () => ({
      scope: { folderWorkspace: null },
      managedWorktree: {
        id: 'r1::wt1',
        repoId: 'r1',
        path: repo.path,
        hostId: 'local',
        displayName: 'wt1'
      }
    }),
    getAgentStatusRowsForPane: () => [
      {
        paneKey: 'pane-1',
        state: 'done',
        agentType: 'claude',
        receivedAt: NOW,
        stateStartedAt: NOW,
        connectionId: null
      }
    ],
    getTerminalHandleForPaneKey: () => 'term-1',
    getTerminalPtyIdForHandle: () => 'pty-1',
    getPtyLivenessVerdict: () => ({ status: 'live' }),
    getTerminalWorktreeIdForHandle: () => 'r1::wt1',
    getPtyExecutionHostMetadata: () => ({ executionHostId: 'local' }),
    readLaunchedAgentForeground: async () => 'agent',
    readCommandMarkForeground: async () => 'agent',
    launchedAgentHostProvesAgent: () => true,
    waitForTerminal: async () => ({ satisfied: true }),
    requireStore: () => ({ getSettings: () => ({}) })
  })
}

function launch(fields: Partial<Automation>, trigger: AutomationRun['trigger'] = 'scheduled') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse calls only the runtime methods above.
  return launchAutomationTerminalAgent(runtime() as unknown as OrcaRuntimeService, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these automation fields.
    automation: {
      id: 'auto-1',
      name: 'Nightly check',
      agentId: 'claude',
      prompt: 'Check the build',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      reuseSession: true,
      ...fields
    } as unknown as Automation,
    run: { id: 'run-2', title: 'Nightly check', scheduledFor: 0, trigger },
    target,
    runs: [previousRun()],
    gate: createAutomationLaunchGate(() => true)
  })
}

describe('a reused terminal session gets the automation label (BAD-1913)', () => {
  beforeEach(() => {
    typed.length = 0
    vi.setSystemTime(NOW)
  })

  it("types the owner's automation prompt first, then Orca's line naming it", async () => {
    const result = await launch({ forkMaker: { kind: 'owner' } } as Partial<Automation>)
    expect(result.terminalHandle).toBe('term-1')
    expect(typed).toHaveLength(1)
    const [text] = typed
    expect(text.startsWith('Check the build\n\n[Orca: ')).toBe(true)
    expect(text).toContain('Nightly check')
    expect(text).toContain('Orca sent it on its schedule; it was not typed in this chat just now.]')
  })

  it("names an agent maker's automation as not the owner's words, for an event run", async () => {
    await launch(
      { forkMaker: { kind: 'agent', bot: 'made-up-bot' } } as Partial<Automation>,
      'event'
    )
    const [text] = typed
    expect(text.startsWith('Check the build\n\n[Orca: ')).toBe(true)
    expect(text).toContain('made-up-bot')
    expect(text).toContain('not your owner')
    expect(text).toContain('Orca sent it for an event it watches')
  })

  it('types a slash command prompt exactly as saved', async () => {
    await launch({
      prompt: '/review the branch',
      forkMaker: { kind: 'owner' }
    } as Partial<Automation>)
    expect(typed).toEqual(['/review the branch'])
  })
})
