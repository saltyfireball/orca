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
