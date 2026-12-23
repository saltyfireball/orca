// BAD-2072 (FORK.md "An automation's saved setup approval is a person's"): the window never sends an
// agent's saved setup hash back as the person's approval, and offers its skipped setup for review.
import { expect, it, vi } from 'vitest'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationMaker } from '../../../../../shared/fork/automation-maker'

const review = vi.hoisted(() => ({ approval: {} as object, asked: 0 }))
vi.mock('@/runtime/repo-hooks/ensure-hooks-confirmed', () => ({
  ensureHooksApproved: async () => {
    review.asked += 1
    return review.approval
  },
  confirmCreatedWorktreeSetupContent: async () => review.approval
}))

import { automationRunSetupReview, confirmAutomationSaveSetup } from './automation-setup-review'

const saved = (forkMaker: AutomationMaker) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the review reads only these fields.
  ({
    projectId: 'r1',
    workspaceMode: 'new_per_run',
    setupDecision: 'run',
    setupTrustHash: 'saved-hash',
    forkMaker
  }) as Automation

const save = (automation: Automation) =>
  confirmAutomationSaveSetup(
    { local: { editingRowKey: 'a-1', targetEdited: false }, list: { visibleRows: [] } },
    {
      prompt: false,
      repoId: 'r1',
      hostId: 'local',
      baseBranch: 'main',
      setupDecision: 'run',
      automation
    }
  )

const AGENT: AutomationMaker = { kind: 'agent', session: 'session-sample' }

it("asks about an agent's saved setup on a save, and sends only what the person approved", async () => {
  review.approval = { decision: 'run', approvedContentHash: 'saved-hash' }
  expect((await save(saved(AGENT))).setupTrustHash).toBe('saved-hash')
  expect(review.asked).toBe(1)
  // The host approved the base's setup, so nothing was shown: the agent's own hash is not sent.
  review.approval = { decision: 'run', projectSetupApproved: true }
  expect((await save(saved(AGENT))).setupTrustHash).toBeUndefined()
  review.asked = 0
  await save(saved({ kind: 'owner' }))
  expect(review.asked).toBe(0)
})

it("reads a skipped setup as approved only by a person's hash", () => {
  const content = { contentHash: 'saved-hash', scriptContent: 'echo sample' }
  const skipped = { skipped: true, content }
  expect(automationRunSetupReview(saved({ kind: 'owner' }), skipped)).toBe('approved')
  expect(automationRunSetupReview(saved(AGENT), skipped)).toEqual({ content })
})
