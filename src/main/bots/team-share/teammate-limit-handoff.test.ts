// BAD-1657: a chat handed off on its own at a usage limit lands in the tab list of the source chat's
// person: a teammate's chat in a shared agent's Home stays theirs, the owner's stays his. Through the
// real runtime, record store and acts-for records.
import { afterEach, expect, it } from 'vitest'
import { limitHandoffRequest } from '../../fork/chat-handoff/chat-handoff-on-limit'
import { teammateTabListKey } from './teammate-rules'
import { C, O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

afterEach(async () => {
  await settleTeammateRig()
})

it('names the source chat’s person for an automatic hand-off', async () => {
  const r = await rig()
  const due = (sessionId: string) => ({ sessionId, to: 'codex' as const, key: `${sessionId}:1` })
  expect(limitHandoffRequest(r.runtime, due(C))).toEqual({
    sessionId: C,
    to: 'codex',
    person: teammateTabListKey(TEAMMATE)
  })
  expect(limitHandoffRequest(r.runtime, due(O)).person).toBe('owner')
})
