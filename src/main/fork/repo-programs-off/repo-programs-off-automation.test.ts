// BAD-1819 (FORK.md): an automation run that makes a new workspace (new_per_run) has no person
// watching, whoever made the automation, so its checkout runs no repository hook or filter unless the
// project is trusted, on the terminal and the chat surface. The real launch functions, runtime and git.
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { launchAutomationTerminalAgent } from '../../automations/launch/automation-terminal-launch'
import { launchAutomationChatAgent } from '../../automations/launch/automation-chat-agent-launch'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import { git, programsProject, type ProgramsProject } from './repo-programs-off.test-support'

const roots: string[] = []
// The chat create looks the automation up for provenance; an unknown one is skipped.
const NO_AUTOMATIONS = { listAutomations: () => [] }
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

function request(p: ProgramsProject) {
  const automation = {
    id: 'auto-sample',
    name: 'Nightly sample',
    prompt: 'Summarize the sample',
    agentId: 'claude',
    projectId: p.repo.id,
    workspaceMode: 'new_per_run',
    reuseSession: false,
    baseBranch: 'main',
    setupDecision: 'skip',
    createdBy: { kind: 'owner' }
  }
  const run = {
    id: 'run-sample',
    title: 'Nightly sample',
    scheduledFor: Date.now(),
    createdAt: Date.now()
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
    automation: automation as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    run: { ...run, trigger: 'schedule' } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    target: { ok: true, cwd: p.repo.path, repo: p.repo } as never,
    runs: [],
    gate: createAutomationLaunchGate(() => true)
  }
}

const created = (p: ProgramsProject): boolean =>
  git(p.repo.path, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree ')).length > 1

// The launch stops right after the real create, so no agent starts; the checkout is what counts.
function project(trusted: boolean): ProgramsProject {
  const p = programsProject(roots, trusted, NO_AUTOMATIONS)
  const create = p.runtime.parts.workspaceCreation.createManagedWorktree.bind(
    p.runtime.parts.workspaceCreation
  )
  p.runtime.parts.workspaceCreation.createManagedWorktree = async (args) => {
    await create(args)
    throw new Error('stopped after the checkout')
  }
  return p
}

async function terminalRun(p: ProgramsProject): Promise<void> {
  await launchAutomationTerminalAgent(p.runtime, request(p)).catch(() => undefined)
}

async function chatRun(p: ProgramsProject): Promise<void> {
  await launchAutomationChatAgent(p.runtime, request(p)).catch(() => undefined)
}

describe('a new_per_run automation run (BAD-1819)', () => {
  it('on the terminal surface runs no post-checkout hook and no smudge filter in an untrusted project', async () => {
    const p = project(false)
    await terminalRun(p)
    expect(created(p)).toBe(true)
    expect(p.ran()).toEqual([])
  }, 60_000)

  it('on the chat surface runs neither in an untrusted project', async () => {
    const p = project(false)
    await chatRun(p)
    expect(created(p)).toBe(true)
    expect(p.ran()).toEqual([])
  }, 60_000)

  it('in a trusted project runs both, as before', async () => {
    const p = project(true)
    await terminalRun(p)
    expect(p.ran()).toEqual(['smudge', 'hook'])
    const q = project(true)
    await chatRun(q)
    expect(q.ran()).toEqual(['smudge', 'hook'])
  }, 60_000)
})
