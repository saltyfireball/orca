// Owner steps in item mail (FORK.md, BAD-747): what bot-items-mail-text.ts says of a step that did not
// work and of every step ticked. That upstream file sits at max-lines, so each place is one call
// (BAD-1640).
import { fenceQuotedText, inlineUntrusted } from '../../shared/quoted-text-fence'
import type { BotItemEventRecord } from '../bots/items/bot-items-schema'

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function failedStep(event: BotItemEventRecord): boolean {
  return event.kind === 'step' && event.data.state === 'failed'
}

/** The words after an event's line: a failed step's error, fenced; upstream's empty text otherwise. */
export function forkSaid(event: BotItemEventRecord): string {
  return failedStep(event) ? `:\n${fenceQuotedText(str(event.data.error) ?? '')}` : ''
}

/** What the bot does next about its steps, in the mail's closing lines. */
export function forkStepNext(
  lines: readonly { event: BotItemEventRecord }[],
  answered: boolean
): string[] {
  return [
    lines.some(({ event }) => failedStep(event))
      ? 'A step did not work: fix it, then set Needs you again with a new set of steps (only the current version, one command per step).'
      : null,
    stepsDoneLine(lines, answered)
  ].filter((line) => line !== null)
}

/** The closing line of a mail with every step ticked: the owner's, or a teammate's (BAD-1680), who
 *  is not the owner and never answers the ask for them. */
function stepsDoneLine(lines: readonly { event: BotItemEventRecord }[], answered: boolean) {
  const done = lines.find(({ event }) => event.kind === 'steps_done')?.event
  if (!done || answered) {
    return null
  }
  return done.actor.kind === 'owner' && done.actor.person
    ? "Your owner's teammate ticked every step, not your owner. Your owner has not answered your ask: carry on where it does not need them."
    : 'Your owner ticked every step: carry on from there.'
}

/** A step event's words. Only a step that did not work is mailed: a tick is recorded, and the last one
 *  mails once as steps_done. */
export function forkStepChangeWords(event: BotItemEventRecord): string | null {
  if (event.kind === 'steps_done') {
    const titles = Array.isArray(event.data.titles) ? event.data.titles.map(String) : []
    const named = titles.map((title, at) => `${at + 1}. ${inlineUntrusted(title, 120)}`).join('; ')
    return `finished every step you gave them (${named || 'all of them'})`
  }
  const number = typeof event.data.index === 'number' ? event.data.index + 1 : 0
  const title = inlineUntrusted(str(event.data.title) ?? '', 120)
  return event.data.state === 'failed'
    ? `says step ${number}${title ? ` ("${title}")` : ''} did not work, with this error`
    : null
}
