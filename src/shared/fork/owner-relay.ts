// Fleet view (BAD-1503, FORK.md): an answer a bot relays from its owner to another bot's item, and the
// hard gates no bot answers on its own: secrets, sign-ins, money, deletes, force pushes and sending
// to other people. Those take the owner's own words, quoted. BAD-1545: a quote names the owner's
// message it comes from (`OwnerQuoteRef`), which the host reads itself; the gate reads the ask and
// the answer.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** `orca fleet answer <item>`: the owner's words on an item, relayed by a bot, by owner token. */
export const FORK_OWNER_RELAY_ANSWER_METHOD = 'fork.botItems.relayAnswer'

export const OWNER_HARD_GATES = [
  'secret',
  'sign-in',
  'money',
  'delete',
  'force-push',
  'send'
] as const
export type OwnerHardGate = (typeof OWNER_HARD_GATES)[number]

const GATE_WORDS: Record<OwnerHardGate, RegExp> = {
  secret:
    /\b(secrets?|passwords?|passphrases?|api[ -]?keys?|(access|auth|api|bearer|refresh|session|oauth|owner|github|gh|npm|personal access) tokens?|credentials?|private keys?|ssh keys?)\b/i,
  'sign-in': /\b(sign(ed|ing)?[ -]?in|log(ged|ging)?[ -]?in|login|2fa|mfa|one[- ]time code|otp)\b/i,
  money:
    /\b(pay|paid|payment|purchase|buy|spend|spending|subscribe|subscription|invoice|charge|billing|refund)\b|\b(upgrade|downgrade)s?\b.{0,30}\b(plan|tier|subscription|seats?|license)\b|[$\u20AC\u00A3]\s?\d/i,
  delete:
    /\b(delete[ds]?|deleting|deletion|wipe[ds]?|wiping|erase[ds]?|erasing|destroy(s|ed|ing)?|purge[ds]?|purging|drop (the )?(table|database|db)|rm -rf|remove (it |them )?(for good|permanently)|revok(e|es|ed|ing)|revocation|git reset --hard|reset --hard|git clean|truncate)\b|\bremov(e|es|ed|ing) (the |this |that |these |those |a |an |my |our |your |all )?(old |stale |unused |remote )?(branch(es)?|repo(sitor(y|ies))?s?|files?|folders?|director(y|ies)|worktrees?|buckets?|databases?|tables?|accounts?|users?|tags?|releases?|data|backups?|keys?|tokens?)\b/i,
  'force-push': /\bforce[- ]?push|push (-f|--force)|--force-with-lease\b/i,
  send: /\b(send|sending|email|e-mail|mail|text|message|post|publish|tweet)\b.{0,40}\b(to (customers?|clients?|people|someone|everyone|the (team|list|channel|public))|publicly|externally)\b|\b(send|sending) (an? )?(e-?mail|sms|text message|newsletter|invite)s?\b|\b(e-?mail|dm|reply to|respond to|write to|forward (it |this |that )?to)\s+(the |a |an |our |my |your )?[a-z][\w.@-]*|\b(publish(es|ed|ing)?|announce[ds]?|announcing)\b/i
}

/** The hard gates the words of an ask touch, in the fixed order above; empty for none. */
export function ownerHardGates(texts: readonly (string | null | undefined)[]): OwnerHardGate[] {
  const words = texts.filter((text): text is string => Boolean(text)).join('\n')
  return OWNER_HARD_GATES.filter((gate) => GATE_WORDS[gate].test(words))
}

export const OWNER_RELAY_NAME_MAX = 120

/** The relaying bot's name as the comment shows it: one line, no Markdown that could restyle it. */
export function relayBotName(name: string): string {
  return name
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[*_`[\]<>#|~\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, OWNER_RELAY_NAME_MAX)
}

/** BAD-1545: the owner's message a quote comes from: a chat on the answering host and its row. */
export type OwnerQuoteRef = { session: string; id: string }

export const OwnerQuoteRefParams = lazyZodSchema(() =>
  z.object({
    session: z.string().min(1).max(256),
    id: z.string().min(1).max(256)
  })
)

const QUOTE_REF_TEXT = /quoted from message ([^\s]+) in chat ([^\s]+?)\._$/

/** The comment a relayed answer posts: the owner's words (quoted for a hard gate), then who relayed it. */
export function relayedAnswerText(input: {
  text: string
  relayedBy: string
  quoted: boolean
  quote?: OwnerQuoteRef
}): string {
  const words = input.text.trim()
  const by = relayBotName(input.relayedBy)
  if (!input.quoted) {
    return `${words}\n\n_Relayed from the owner by ${by}._`
  }
  const quote = words
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  const from = input.quote ? ownerQuoteRefText(input.quote) : 'quoted'
  return `${quote}\n\n_Relayed from the owner by ${by}: the owner's own words, ${from}._`
}

/** How a stored answer names the owner's message it quotes. */
export function ownerQuoteRefText(ref: OwnerQuoteRef): string {
  return `quoted from message ${ref.id} in chat ${ref.session}`
}

/** BAD-1545: a reply body that says it relays the owner's words, with its words and the message it
 *  names; null for any other body. The host reads the claim before it posts the reply. */
export function readRelayedAnswer(
  body: string
): { words: string; by: string; quote: OwnerQuoteRef | null } | null {
  const at = body.lastIndexOf('\n\n_Relayed from the owner by ')
  if (at === -1) {
    return null
  }
  const line = body.slice(at + 2).trim()
  const match = QUOTE_REF_TEXT.exec(line)
  const words = body
    .slice(0, at)
    .split('\n')
    .map((part) => part.replace(/^> ?/, ''))
    .join('\n')
  const by = /^_Relayed from the owner by (.+?)(?::|\._$)/.exec(line)?.[1] ?? ''
  return { words, by, quote: match ? { id: match[1]!, session: match[2]! } : null }
}

/** Why a relayed or token answer to a hard-gate ask was refused; nothing was posted. */
export function hardGateRefusal(gates: readonly OwnerHardGate[]): string {
  return `That ask or its answer is a hard gate (${gates.join(', ')}): only the owner's own words answer it. Pass the id of the owner's message in your own chat with --owner-message (orca chat history --json gives each message's id, and by: owner on the owner's; the words must be in it, and it must be newer than the ask), or leave it for the owner to answer in the app or on the phone. Nothing was posted.`
}

export const ForkOwnerRelayAnswerParams = lazyZodSchema(() =>
  z
    .object({
      ownerToken: z.string().min(1).max(200),
      item: z.string().trim().min(1).max(128),
      text: z.string().max(20_000),
      relayedBy: z.string().trim().min(1).max(OWNER_RELAY_NAME_MAX),
      /** The text is the owner's own words, unchanged. Since BAD-1545 a hard gate also needs
       *  `ownerMessage`; the flag alone passes nothing. */
      ownerQuote: z.literal(true).optional(),
      /** BAD-1545: the owner's message the words are quoted from, read by the host. */
      ownerMessage: OwnerQuoteRefParams.optional(),
      botId: z.string().min(1).max(128).optional(),
      questionId: z.string().min(1).max(128).optional(),
      requestId: z.string().min(1).max(128).optional()
    })
    .refine((value) => value.text.trim().length > 0, 'Missing text')
    .refine((value) => relayBotName(value.relayedBy).length > 0, 'Missing relaying bot name')
)

export type ForkOwnerRelayAnswerResult = {
  eventId: string | null
  item: { number: number; status: string; owner: string | null }
  hardGates: OwnerHardGate[]
  quoted: boolean
  /** BAD-1545: the owner's message a hard-gate answer quotes. */
  quote?: OwnerQuoteRef & { words: string }
}
