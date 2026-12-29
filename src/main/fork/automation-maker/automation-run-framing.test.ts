// BAD-2132: the fork builds a run's text itself (BAD-1640), so upstream's notice that a wait ran out
// after 7 days, not at a deadline somebody set, has to survive here: the bot reads it to decide
// whether to wait again.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { expect, it } from 'vitest'
import { WAIT_EXPIRY_MS } from '../../../shared/automation-once'
import { runMessage } from './automation-run-framing'

type Args = Parameters<typeof runMessage>

const CREATED = Date.UTC(2026, 10, 1)

function textOf(once: { by?: number }, scheduledFor: number): string {
  const automation = {
    id: 'wait-1',
    name: 'Wait',
    prompt: 'Look at the checks.',
    createdAt: CREATED,
    once,
    on: [{ id: 'ci', source: 'github', event: 'ci_finished', subject: 'org/repo#1' }],
    forkMaker: { kind: 'owner' }
  }
  return runMessage(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run's text reads only these fields.
    automation as unknown as Args[0],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    { id: 'run-1', trigger: 'scheduled', scheduledFor } as Args[1],
    null,
    { kind: 'chat' },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    { bot: { id: 'bot-1' } } as Args[4],
    botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS).questions.expiredWait
  ).text
}

it('tells a wait that expired after 7 days from one whose own deadline came', () => {
  expect(textOf({}, CREATED + WAIT_EXPIRY_MS)).toBe(
    "Look at the checks.\n\n[Orca: nothing you were waiting for came within 7 days (expired 2026-11-08T00:00:00.000Z). This is the wait's only run — wait again, move the item, or close it.]"
  )
  expect(textOf({ by: CREATED + 3_600_000 }, CREATED + 3_600_000)).toBe(
    "Look at the checks.\n\n[Orca: the deadline 2026-11-01T01:00:00.000Z came before the event you were waiting for. This is the wait's only run.]"
  )
})
