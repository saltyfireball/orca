// Fleet view (BAD-1503, FORK.md): an answer a bot relays from its owner to another bot's item, and the
// hard gates no bot answers on its own: secrets, sign-ins, money, deletes, force pushes and sending
// to other people. Those take the owner's own words, quoted.
import * as z from 'zod'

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
    /\b(pay|paid|payment|purchase|buy|spend|spending|subscribe|subscription|invoice|charge|billing|refund)\b|[$\u20AC\u00A3]\s?\d/i,
  delete:
    /\b(delete|deleting|deletion|wipe|erase|destroy|purge|drop (the )?(table|database|db)|rm -rf|remove (it |them )?(for good|permanently))\b/i,
  'force-push': /\bforce[- ]?push|push (-f|--force)|--force-with-lease\b/i,
  send: /\b(send|sending|email|e-mail|mail|text|message|post|publish|tweet)\b.{0,40}\b(to (customers?|clients?|people|someone|everyone|the (team|list|channel|public))|publicly|externally)\b|\b(send|sending) (an? )?(e-?mail|sms|text message|newsletter|invite)s?\b/i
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

/** The comment a relayed answer posts: the owner's words (quoted for a hard gate), then who relayed it. */
export function relayedAnswerText(input: {
  text: string
  relayedBy: string
  quoted: boolean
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
  return `${quote}\n\n_Relayed from the owner by ${by}: the owner's own words, quoted._`
}

/** Why a relayed or token answer to a hard-gate ask was refused; nothing was posted. */
export function hardGateRefusal(gates: readonly OwnerHardGate[]): string {
  return `That ask is a hard gate (${gates.join(', ')}): only the owner's own words answer it. Pass them unchanged with --owner-quote, or leave it for the owner. Nothing was posted.`
}

export const ForkOwnerRelayAnswerParams = z
  .object({
    ownerToken: z.string().min(1).max(200),
    item: z.string().trim().min(1).max(128),
    text: z.string().max(20_000),
    relayedBy: z.string().trim().min(1).max(OWNER_RELAY_NAME_MAX),
    /** The text is the owner's own words, unchanged: the one way to answer a hard gate. */
    ownerQuote: z.literal(true).optional(),
    botId: z.string().min(1).max(128).optional(),
    questionId: z.string().min(1).max(128).optional(),
    requestId: z.string().min(1).max(128).optional()
  })
  .refine((value) => value.text.trim().length > 0, 'Missing text')
  .refine((value) => relayBotName(value.relayedBy).length > 0, 'Missing relaying bot name')

export type ForkOwnerRelayAnswerResult = {
  eventId: string | null
  item: { number: number; status: string; owner: string | null }
  hardGates: OwnerHardGate[]
  quoted: boolean
}
