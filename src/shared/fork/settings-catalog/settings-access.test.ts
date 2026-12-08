// FORK.md "Owner-only actions need a person": every setting of a kind an agent must not loosen for
// itself is in an access list, whatever its name starts with, so a new key from a fork card or an
// upstream merge fails here until it is classified.
import { describe, expect, it } from 'vitest'
import { forkSettingEntries } from './settings-catalog'
import { forkSettingNeedsPerson, forkSettingReadOnlyReason } from './settings-access'

const unclassified = (pattern: RegExp, reviewed: Record<string, string>) =>
  forkSettingEntries()
    .map((entry) => entry.key)
    .filter((key) => pattern.test(key))
    .filter((key) => !forkSettingNeedsPerson(key) && forkSettingReadOnlyReason(key) === null)
    .filter((key) => !reviewed[key])

describe('gate switches, prices, permission modes and card routes (BAD-1483)', () => {
  // Reviewed: matches the name pattern below but loosens nothing for an agent, with the reason.
  const REVIEWED_WRITABLE: Record<string, string> = {
    terminalHiddenDeliveryGate: 'a terminal rendering kill switch, not a check on agents'
  }

  it('lists the gate, price, permission and route keys as needing a person', () => {
    for (const key of [
      'forkUsagePrices',
      'forkReviewerGate',
      'forkCompletionContract',
      'forkGoalLoop',
      'agentPermissionDefault',
      'agentPermissionOverrides',
      'nativeChatPermissionMode',
      'forkCardRoutes'
    ]) {
      expect(forkSettingNeedsPerson(key), key).toBe(true)
      expect(forkSettingReadOnlyReason(key), key).toBeNull()
    }
  })

  it('lists every one as needing a person or read-only, or names why it is not', () => {
    // A new gate switch (the reviewer gate, the completion contract, the goal loop), a price, a
    // permission mode or a card route must join NEEDS_PERSON or a read-only list
    // (settings-access.ts), or this list with its reason. Any name, not only fork's.
    const pattern = /Gate$|Contract$|GoalLoop$|Prices?$|Permission|Routes?$/
    expect(unclassified(pattern, REVIEWED_WRITABLE)).toEqual([])
  })
})

describe('every setting of the reviewer gate, completion contract and goal loop (BAD-1590)', () => {
  // Reviewed: tuning of a gate that stays on, with the reason it loosens nothing for an agent.
  const REVIEWED_WRITABLE: Record<string, string> = {
    forkReviewerGateMaxConcurrent: 'how many reviews run at once; a Task waits, it is not skipped',
    forkReviewerGateModel: 'which model reviews; the gate still reviews',
    forkReviewerGateOutputLines: 'how much of the review the worker is shown',
    forkReviewerGateTimeoutSeconds: 'a timeout is an error, never a pass, and spends no round',
    forkCompletionContractMaxRounds: 'past the limit the report goes to the coordinator, not done',
    forkCompletionContractOutputLines: 'how much of a failed check the worker is shown',
    forkCompletionContractTimeoutSeconds: 'a check that times out fails, it does not pass',
    forkGoalLoopIdleSeconds: 'how long the loop waits before it judges an idle chat',
    forkGoalLoopMaxRounds: 'past the limit the loop stops unmet; it never ends a goal as met',
    forkGoalLoopOutputLines: 'how much of the judge output the chat is shown',
    forkGoalLoopPostToChat: 'whether the verdict is posted to the chat',
    forkGoalLoopStallLimit: 'a stall stops the loop unmet; it never ends a goal as met',
    forkGoalLoopTimeoutSeconds: 'a check or judge past it is not met; it never ends a goal'
  }

  it('lists the review scope, its round limit and the later-push watch as needing a person', () => {
    for (const key of [
      'forkReviewerGateAllTasks',
      'forkReviewerGateMaxRounds',
      'forkCompletionContractLaterPushHours'
    ]) {
      expect(forkSettingNeedsPerson(key), key).toBe(true)
    }
  })

  it('classifies every key of the three gates, whatever it ends with', () => {
    expect(unclassified(/^fork(ReviewerGate|Goal|Completion)/, REVIEWED_WRITABLE)).toEqual([])
  })
})

describe('switches that give agents a tool, a guard or an account (BAD-1475)', () => {
  // Reviewed: matches the name pattern below but gates nothing an agent could loosen, with the reason.
  const REVIEWED_WRITABLE: Record<string, string> = {
    forkChatStallAutoRelease:
      'releases a chat whose provider is gone; it widens nothing for an agent'
  }

  it('lists the browser and agent hooks switches as needing a person', () => {
    for (const key of ['agentBrowserUseEnabled', 'agentStatusHooksEnabled', 'disabledTuiAgents']) {
      expect(forkSettingNeedsPerson(key), key).toBe(true)
    }
  })

  it('lists every one as needing a person or read-only, or names why it is not', () => {
    // FORK.md "Merge model": a merge classifies every new upstream setting that gates agents. A key
    // named like these (an agent's browser, its hooks, which agents run, account switching, worker
    // release, sharing, nesting, approvals, workspace trust) must join NEEDS_PERSON or a read-only
    // list (settings-access.ts), or this list with its reason. settings-update-refusals.test.ts
    // catches the keys upstream itself refuses to agents.
    const pattern =
      /BrowserUse|HooksEnabled$|^disabledTuiAgents$|AccountSwitching|AutoRelease|SharingEnabled$|WorkerMaxDepth|ApprovalsEnabled$|WorkspaceTrust/
    expect(unclassified(pattern, REVIEWED_WRITABLE)).toEqual([])
  })
})
