// Go ahead on a reversible ask (BAD-1873, FORK.md "A reversible question goes ahead"): an agent marks
// each question of a Needs you ask --reversible with a --recommended answer; with the owner's setting
// on, an ask nobody answered in time is answered with those answers, recorded as taken by default and
// listed for review. A hard gate (owner-relay.ts) never goes ahead, whatever the asker marked, and
// tool approvals and orchestration gates are not item asks, so nothing here reaches them.
// BAD-1920: the words alone decided the hard gate, so a send or a push worded plainly went ahead. Each
// reversible question now names the step its answer starts (--step), and only a local, reversible
// step goes ahead; a hard step, an unknown one or none waits. The words stay an extra refusal.
// Pure parts shared by the host, the CLI and the tests.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  botItemQuestionShape,
  botItemQuickReplyText,
  type BotItemAsk,
  type BotItemQuestionShape
} from '../bots/items/bot-item-ask'
import { ownerHardGates, type OwnerHardGate } from './owner-relay'

export type ForkItemGoAheadSettings = {
  /** Fork (BAD-1873): an unanswered Needs you ask whose every question its agent marked reversible, with a recommended answer and no hard gate in its words, is answered with the recommended answers after its time. Off unless true; only a person turns it on. */
  forkItemGoAhead?: boolean
  /** Fork (BAD-1873): minutes a reversible ask waits when its agent names no time (5 to 10080); unset is 30. */
  forkItemGoAheadMinutes?: number
}

/** Steps an answer may start on its own: nothing leaves the machine and nothing is lost. */
export const ITEM_GO_AHEAD_REVERSIBLE_STEPS = ['local-edit', 'wording', 'approach'] as const
/** Steps that always wait for the owner; `other` is any step not listed. */
export const ITEM_GO_AHEAD_HARD_STEPS = [
  'push',
  'force-push',
  'send',
  'delete',
  'spend',
  'sign-in',
  'secret',
  'other'
] as const
export const ITEM_GO_AHEAD_STEPS: readonly string[] = [
  ...ITEM_GO_AHEAD_REVERSIBLE_STEPS,
  ...ITEM_GO_AHEAD_HARD_STEPS
]

function reversibleStep(step: string | undefined): boolean {
  return (ITEM_GO_AHEAD_REVERSIBLE_STEPS as readonly (string | undefined)[]).includes(step)
}

export const ITEM_GO_AHEAD_DEFAULT_MINUTES = 30
export const ITEM_GO_AHEAD_MIN_MINUTES = 5
export const ITEM_GO_AHEAD_MAX_MINUTES = 7 * 24 * 60

/** The owner's comment Orca posts carries this request id: the mark that nobody chose it, written in
 *  the same transaction as the answer. */
export const ITEM_GO_AHEAD_REQUEST_PREFIX = 'fork-go-ahead:'

export function itemGoAheadRequestId(askEventId: number, minutes: number): string {
  return `${ITEM_GO_AHEAD_REQUEST_PREFIX}${askEventId}:${minutes}`
}

/** The minutes a default answer waited, read back from its request id; null for any other comment. */
export function itemGoAheadMinutesOf(data: Record<string, unknown>): number | null {
  const id = data.requestId
  if (typeof id !== 'string' || !id.startsWith(ITEM_GO_AHEAD_REQUEST_PREFIX)) {
    return null
  }
  const minutes = Number(id.slice(ITEM_GO_AHEAD_REQUEST_PREFIX.length).split(':')[1])
  return Number.isInteger(minutes) && minutes > 0 ? minutes : null
}

export function itemGoAheadMinutes(settings: ForkItemGoAheadSettings | null | undefined): number {
  const minutes = settings?.forkItemGoAheadMinutes
  return typeof minutes === 'number' &&
    Number.isInteger(minutes) &&
    minutes >= ITEM_GO_AHEAD_MIN_MINUTES &&
    minutes <= ITEM_GO_AHEAD_MAX_MINUTES
    ? minutes
    : ITEM_GO_AHEAD_DEFAULT_MINUTES
}

/** Every word of the ask the owner would read: its context, each question, each option and its hint. */
function askWords(ask: BotItemAsk): string[] {
  return [
    ask.context,
    ...ask.questions.flatMap((question) => [
      question.prompt,
      ...question.options.flatMap((option) => [option.label, option.detail])
    ])
  ].filter((words): words is string => typeof words === 'string')
}

export function itemGoAheadHardGates(ask: BotItemAsk): OwnerHardGate[] {
  return ownerHardGates(askWords(ask))
}

/** Why an ask marked reversible is refused when it is written; null when it is not marked, or may go. */
export function itemGoAheadWriteRefusal(ask: BotItemAsk | undefined): string | null {
  if (!ask) {
    return null
  }
  const unknown = ask.questions.find(
    (question) => question.step !== undefined && !ITEM_GO_AHEAD_STEPS.includes(question.step)
  )
  if (unknown) {
    return `--step takes one of ${ITEM_GO_AHEAD_STEPS.join(', ')}.`
  }
  const marked = ask.questions.some((question) => question.reversible === true)
  if (!marked) {
    return ask.goAheadMinutes === undefined
      ? null
      : '--go-ahead-after needs every --ask marked --reversible.'
  }
  if (ask.questions.some((question) => question.reversible === true && question.multi)) {
    return '--reversible goes ahead with one recommended answer, so it does not take --multi.'
  }
  if (ask.questions.some((q) => q.reversible === true && q.recommended === undefined)) {
    return '--reversible needs the --recommended answer it would go ahead with.'
  }
  const reversible = ask.questions.filter((question) => question.reversible === true)
  if (reversible.some((question) => question.step === undefined)) {
    return `--reversible needs the --step its answer starts (${ITEM_GO_AHEAD_REVERSIBLE_STEPS.join(', ')}).`
  }
  const hard = reversible.find((question) => !reversibleStep(question.step))
  if (hard) {
    return `A ${hard.step} step always waits for the owner, so it cannot be marked --reversible. Ask it without --reversible.`
  }
  const gates = itemGoAheadHardGates(ask)
  if (gates.length > 0) {
    return `This ask touches a hard gate (${gates.join(', ')}), which always waits for the owner, so it cannot be marked --reversible. Ask it without --reversible.`
  }
  return null
}

/** The answer an ask goes ahead with, or why it waits: every question reversible with a recommended
 *  single answer and a reversible step, and no hard gate in any of its words. */
export function itemGoAheadAnswer(
  ask: BotItemAsk | null,
  data: Record<string, unknown>
): { text: string } | { waits: string } {
  if (!ask || ask.questions.length === 0) {
    return { waits: 'no ask' }
  }
  for (const question of ask.questions) {
    if (question.reversible !== true) {
      return { waits: 'not reversible' }
    }
    if (question.recommended === undefined || question.multi) {
      return { waits: 'no recommended answer' }
    }
    if (!reversibleStep(question.step)) {
      return { waits: question.step === undefined ? 'no step' : 'hard step' }
    }
  }
  if (itemGoAheadHardGates(ask).length > 0) {
    return { waits: 'hard gate' }
  }
  const shape: BotItemQuestionShape = botItemQuestionShape(data)
  const lines = shape.decisions.map((decision) => {
    const reply = decision.replies.find((entry) => entry.recommended)
    return reply ? botItemQuickReplyText(shape, decision, reply) : null
  })
  if (lines.length !== ask.questions.length || lines.some((line) => line === null)) {
    return { waits: 'no recommended answer' }
  }
  return { text: lines.join('\n') }
}

/** What the agent's mail adds to a default answer, and to the owner's later answer that replaces it. */
export function itemGoAheadMailNote(data: Record<string, unknown>): string {
  const minutes = itemGoAheadMinutesOf(data)
  if (minutes !== null) {
    return `\n  [Orca: nobody answered within ${minutes} minutes, so Orca took the recommended answers you marked reversible; your owner did not choose them and may change them. Carry on with them only for the step you named, in a way that can still be undone: a push, a send, a delete or a spend needs your owner's own answer.]`
  }
  if (typeof data.forkReplacesDefault === 'string') {
    return `\n  [Orca: your owner answered the question Orca had answered by default (event ${data.forkReplacesDefault}): this answer replaces that one. Undo what the default answer started if it differs.]`
  }
  return ''
}

/** `orca bot item defaults`: the asks Orca answered by default, newest first. */
export const FORK_ITEM_GO_AHEAD_LIST_METHOD = 'fork.botItems.goAheadTaken'

export const ItemGoAheadListParams = lazyZodSchema(() =>
  z.object({
    days: z.number().int().min(1).max(365).optional()
  })
)

export type ItemGoAheadTaken = {
  uid: string
  number: number
  ownerBotId: string
  title: string
  status: string
  /** The default answer's comment. */
  eventId: string
  at: number
  minutes: number
  answer: string
  /** The owner's later answer that replaced it, if any. */
  replacedBy: string | null
}

export type ItemGoAheadListResult = { taken: ItemGoAheadTaken[]; enabled: boolean }

export const ITEM_GO_AHEAD_UNDO =
  'To undo one, answer its question again in Orca (the item, the Needs you list or a quick reply): the agent is told your answer replaces the one taken by default.'
