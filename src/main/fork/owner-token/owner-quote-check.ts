// BAD-1545 (FORK.md "Fleet view"): a hard-gate answer relayed for the owner takes the owner's own
// words, and the host reads them itself: the caller names the owner's message (a chat on this host
// and its row), and the message must be a person's message the owner typed (the desktop window, or a
// phone the owner marked as theirs, BAD-1150), in a bot's own chat, newer than the ask, with the
// answer's words in it as whole words (BAD-1583); a short answer only from a short message or one
// naming the ask. Anything else (another bot's mail, an automation turn, the bot's own text, an
// unmarked device, a chat on another computer) is refused and nothing is posted. BAD-1624: a run
// taken from beside a negation or condition is refused, and one message releases one ask.
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import { relayBotName, type OwnerQuoteRef } from '../../../shared/fork/owner-relay'
import type { BotController } from '../../bots/core/bot-controller'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { ownerTypist } from '../custom-acp-agents/custom-acp-turn-author'
import { ownerQuoteUses, type OwnerQuoteAsk } from './owner-quote-uses'
import { DEFERRAL, narrowsShortAnswer } from './owner-quote-narrowing'

export type OwnerQuote = OwnerQuoteRef & { words: string }

export class OwnerQuoteError extends Error {}

const ANSWER_ELSEWHERE =
  'Leave it for the owner to answer in the app or on the phone. Nothing was posted.'

/** BAD-1583: an answer this many words or fewer needs a short owner's message or one naming the ask. */
export const OWNER_SHORT_ANSWER_WORDS = 3
export const OWNER_SHORT_MESSAGE_WORDS = 12

const WORD = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu

/** Lower-case words, punctuation dropped; a curly apostrophe reads as a straight one. */
export function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(WORD) ?? []).map((word) => word.replace(/\u2019/g, "'"))
}

/** Where `run` stands in `words`, each start. */
function runsAt(words: readonly string[], run: readonly string[]): number[] {
  const at: number[] = []
  if (run.length === 0) {
    return at
  }
  for (let start = 0; start + run.length <= words.length; start++) {
    if (run.every((word, i) => words[start + i] === word)) {
      at.push(start)
    }
  }
  return at
}

function holdsRun(words: readonly string[], run: readonly string[]): boolean {
  return runsAt(words, run).length > 0
}

/** BAD-1624: words that turn a run taken out of their sentence into something the owner did not say. */
const NEGATION = new Set([
  'not',
  'no',
  'never',
  'nor',
  'neither',
  'none',
  'nothing',
  'cannot',
  'without',
  'except',
  'dont',
  'doesnt',
  'didnt',
  'wont',
  'cant',
  'shouldnt',
  'isnt',
  'arent'
])
const CONDITION = new Set([
  'unless',
  'until',
  'till',
  'after',
  'if',
  'when',
  'whenever',
  'before',
  'once',
  'provided'
])
/** BAD-1677: words that narrow or put off what stands beside them (yes but only..., delete it first). */
const RESTRICTION = new Set([
  'only',
  'but',
  'wait',
  'hold',
  'later',
  'first',
  'instead',
  'maybe',
  'perhaps',
  'yet',
  'however',
  'though',
  'although'
])
/** One sentence and its closing marks; a sentence the owner closed with `?` is a question. */
const SENTENCE = /[^.!?;\n]*[.!?;\n]*/gu

type Guard = 'negated' | 'restricted' | 'conditioned'
type Sentence = { words: string[]; question: boolean }

function guardOf(word: string): Guard | null {
  if (NEGATION.has(word) || word.endsWith("n't")) {
    return 'negated'
  }
  if (RESTRICTION.has(word) || DEFERRAL.has(word)) {
    return 'restricted'
  }
  return CONDITION.has(word) ? 'conditioned' : null
}

function sentencesOf(message: string): Sentence[] {
  return (message.match(SENTENCE) ?? [])
    .map((text) => ({ words: wordsOf(text), question: /\?[.!?;\n]*$/u.test(text) }))
    .filter((sentence) => sentence.words.length > 0)
}

const GUARD_ORDER: readonly Guard[] = ['negated', 'restricted', 'conditioned']

/** BAD-1624, BAD-1677: why the run at `start` is not the owner's answer: a sentence it stands in is a
 *  question, a negation, restriction or condition word stands beside it in its sentences, or a later
 *  sentence holds one (the owner took it back or narrowed it). */
function runRefusal(
  sentences: readonly Sentence[],
  start: number,
  length: number
): Exclude<OwnerWordsRefusal, 'missing' | 'long'> | null {
  let offset = 0
  let question = false
  let after = false
  let takenBack = false
  const beside = new Set<Guard>()
  for (const sentence of sentences) {
    const end = offset + sentence.words.length
    if (end > start && offset < start + length) {
      question ||= sentence.question
      for (let at = offset; at < end; at++) {
        const guard =
          at < start || at >= start + length ? guardOf(sentence.words[at - offset]!) : null
        if (guard) {
          beside.add(guard)
        }
      }
      after = true
    } else if (after && sentence.words.some((word) => guardOf(word) !== null)) {
      takenBack = true
    }
    offset = end
  }
  if (question) {
    return 'question'
  }
  const guard = GUARD_ORDER.find((g) => beside.has(g))
  return guard ?? (takenBack ? 'taken-back' : null)
}

const REFUSAL_ORDER = ['question', 'negated', 'restricted', 'conditioned', 'taken-back'] as const

/** What the owner's message may name to show a short answer is about this ask. */
export type OwnerAskNames = { item?: number; ids?: readonly string[] }

/** Whether `message` names the ask in a written form: `item 12`, `#12`, or a question or message id
 *  (`e41`, `msg_...`); a bare number is not an id (BAD-1624), it stands in too many messages. */
export function namesAsk(message: string, names: OwnerAskNames): boolean {
  const words = wordsOf(message)
  if (names.item !== undefined) {
    const item = String(names.item)
    if (holdsRun(words, ['item', item]) || new RegExp(`#${item}(?![\\p{N}])`, 'u').test(message)) {
      return true
    }
  }
  return (names.ids ?? []).some((id) => {
    const run = wordsOf(id)
    return !run.every((word) => /^\p{N}+$/u.test(word)) && holdsRun(words, run)
  })
}

export type OwnerWordsRefusal =
  | 'missing'
  | 'question'
  | 'negated'
  | 'restricted'
  | 'conditioned'
  | 'taken-back'
  | 'narrowed'
  | 'long'

/** Why the answer's words do not answer from `message`, or null when they do (BAD-1583): its words
 *  in order on word boundaries, and a short answer only from a short message or one naming the ask.
 *  BAD-1624: the whole message, or a run with no negation or condition word beside it in its sentence.
 *  BAD-1677: never a question, no restricting word beside it, and no such word in a later sentence.
 *  BAD-1725: no deferral word (tomorrow, tonight, ...) either, and a short answer from a short
 *  message only with plain assent beside it. */
export function ownerWordsRefusal(
  message: string,
  answer: string,
  names: OwnerAskNames = {}
): OwnerWordsRefusal | null {
  const said = wordsOf(message)
  const run = wordsOf(answer)
  const starts = runsAt(said, run)
  if (starts.length === 0) {
    return 'missing'
  }
  const sentences = sentencesOf(message)
  const refusals = starts.map((start) => runRefusal(sentences, start, run.length))
  if (!refusals.includes(null)) {
    return REFUSAL_ORDER.find((kind) => refusals.includes(kind))!
  }
  if (run.length <= OWNER_SHORT_ANSWER_WORDS && said.length <= OWNER_SHORT_MESSAGE_WORDS) {
    const named = namesAsk(message, names)
    const nameWords = named ? wordsOf([names.item ?? '', ...(names.ids ?? [])].join(' ')) : []
    const bare = sentences.map((sentence) => sentence.words)
    const plain = starts.some(
      (start, i) => refusals[i] === null && !narrowsShortAnswer(bare, start, run.length, nameWords)
    )
    if (!plain) {
      return 'narrowed'
    }
  }
  if (
    run.length > OWNER_SHORT_ANSWER_WORDS ||
    said.length <= OWNER_SHORT_MESSAGE_WORDS ||
    namesAsk(message, names)
  ) {
    return null
  }
  return 'long'
}

/** BAD-1677: the rule that held, named in the refusal. */
const RULE_HELD: Record<Exclude<OwnerWordsRefusal, 'missing' | 'long'>, string> = {
  question: "The answer's words are a question (a sentence ending in ?), not an answer,",
  negated: "The answer's words stand beside a negation (not, no, never, ...) in the same sentence",
  restricted:
    "The answer's words stand beside a word that restricts or puts them off (only, but, wait, hold, later, first, tomorrow, tonight, ...) in the same sentence",
  conditioned:
    "The answer's words stand beside a condition (unless, until, after, if, when, before, ...) in the same sentence",
  'taken-back':
    "The answer's words are followed by a sentence that takes them back or narrows them (no, not, but, only, wait, tomorrow, ...)",
  narrowed:
    "The answer is short and the owner's short message adds more than assent to it (a time, a place or a scope, such as on staging or for the docs), which may narrow it,"
}

function textOf(blocks: readonly NativeChatBlock[]): string {
  return blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
}

function askName(names: OwnerAskNames = {}): string {
  const all = [
    ...(names.item !== undefined ? [`item #${names.item}`] : []),
    ...(names.ids ?? []).map((id) => id.slice(0, 120))
  ]
  return all.length > 0 ? all.join(' or ') : 'the ask'
}

/** The owner's words `ref` names, checked; throws `OwnerQuoteError` with why it is not a quote. */
export async function readOwnerQuote(input: {
  bots: Pick<BotController, 'list'>
  ref: OwnerQuoteRef
  /** The relaying bot's name, as it signs the answer. */
  relayedBy?: string
  /** When the ask was made: the owner's message must be newer. */
  askedAt: number
  /** The answer's words, which must be in the owner's message. */
  text: string
  /** The item number or ids a long owner's message may name to settle a short answer. */
  names?: OwnerAskNames
  /** BAD-1624: the ask this answer settles; the message then releases no other unless it names it. */
  ask: OwnerQuoteAsk
}): Promise<OwnerQuote> {
  const { ref } = input
  const host = getStructuredAgentSessionHost()
  const chat = host?.deps?.store.getConversation(ref.session)
  if (!host || !chat) {
    throw new OwnerQuoteError(
      `No chat ${ref.session.slice(0, 120)} on this computer, so the owner's message could not be read here. ${ANSWER_ELSEWHERE}`
    )
  }
  const bot = botOfSession(input.bots, ref.session, host)
  if (!bot) {
    throw new OwnerQuoteError(
      `Chat ${ref.session.slice(0, 120)} is not a bot's own chat. ${ANSWER_ELSEWHERE}`
    )
  }
  if (
    input.relayedBy !== undefined &&
    relayBotName(input.relayedBy).toLowerCase() !== relayBotName(bot.name).toLowerCase()
  ) {
    throw new OwnerQuoteError(
      `Chat ${ref.session.slice(0, 120)} is ${relayBotName(bot.name)}'s, not the relaying bot's. ${ANSWER_ELSEWHERE}`
    )
  }
  // BAD-1587: one read by row id, however many rows followed it.
  const row = await host.historyItem(ref.session, ref.id).catch(() => null)
  const body = row?.body
  if (!row || body?.kind !== 'message') {
    throw new OwnerQuoteError(
      `No message ${ref.id.slice(0, 120)} in that chat. ${ANSWER_ELSEWHERE}`
    )
  }
  if (body.role !== 'user' || body.from || !ownerTypist(body.typedBy)) {
    throw new OwnerQuoteError(
      `Message ${ref.id.slice(0, 120)} was not typed by the owner (only the owner's own messages in the app or on a phone they marked count). ${ANSWER_ELSEWHERE}`
    )
  }
  if (row.observedAt <= input.askedAt) {
    throw new OwnerQuoteError(
      `Message ${ref.id.slice(0, 120)} is older than the ask, so it does not answer it. ${ANSWER_ELSEWHERE}`
    )
  }
  const words = textOf(body.blocks)
  const refusal = ownerWordsRefusal(words, input.text, input.names)
  if (refusal === 'missing') {
    throw new OwnerQuoteError(
      `The answer's words are not in the owner's message ${ref.id.slice(0, 120)} as whole words; pass them unchanged. ${ANSWER_ELSEWHERE}`
    )
  }
  if (refusal !== null && refusal !== 'long') {
    throw new OwnerQuoteError(
      `${RULE_HELD[refusal]} in the owner's message ${ref.id.slice(0, 120)}, so taken alone they may say the opposite of what the owner meant. Pass the owner's whole message or one whole sentence of it, or ask the owner again. ${ANSWER_ELSEWHERE}`
    )
  }
  if (refusal === 'long') {
    throw new OwnerQuoteError(
      `The answer is ${OWNER_SHORT_ANSWER_WORDS} words or fewer, and the owner's message ${ref.id.slice(0, 120)} is longer than ${OWNER_SHORT_MESSAGE_WORDS} words and does not name ${askName(input.names)}, so it may be about something else. ${ANSWER_ELSEWHERE}`
    )
  }
  const held = await ownerQuoteUses().claim(
    `${ref.session} ${ref.id}`,
    input.ask,
    namesAsk(words, input.names ?? {}),
    row.observedAt
  )
  if (held && 'used' in held) {
    throw new OwnerQuoteError(
      `The owner's message ${ref.id.slice(0, 120)} already released another hard-gated ask (${held.used.slice(0, 120)}); one owner's message releases one ask. Ask the owner again: a newer message, or one that names ${askName(input.names)}. ${ANSWER_ELSEWHERE}`
    )
  }
  if (held) {
    throw new OwnerQuoteError(
      `The owner's message ${ref.id.slice(0, 120)} is older than ${new Date(held.lostAt).toISOString()}, when the record of which owner's message released which ask was found missing or unreadable, so it may already have released another ask. Ask the owner again: a newer message, or one that names ${askName(input.names)}. ${ANSWER_ELSEWHERE}`
    )
  }
  return { ...ref, words }
}
