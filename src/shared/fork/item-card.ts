// A bot item and the Linear card it links (BAD-1111, FORK.md "An item closes its card"): the pure
// rules. A card is a Linear issue URL the item linked as its work (`item link <n> KEY`, BAD-2035); a
// URL linked as it is, or the issue an item started from, is a reference and never moved.
import { botItemLinearKeyOfUrl } from '../bots/items/bot-item-link-names'

/** A bare card key as `item link` takes it: upper case, as Linear writes keys, so a file named
 *  `notes-2` stays a file. */
const BARE_CARD_KEY = /^[A-Z][A-Z0-9]{0,15}-[0-9]{1,9}$/

/** How much of a comment or note goes on the card as the proof. */
export const ITEM_CARD_PROOF_CAP = 4_000

export function isBareItemCardKey(ref: string): boolean {
  return BARE_CARD_KEY.test(ref.trim())
}

/** One URL per card, without Linear's title slug: `https://linear.app/<org>/issue/<KEY>`. */
export function itemCardUrl(issueUrl: string): string | null {
  const key = botItemLinearKeyOfUrl(issueUrl)
  if (!key) {
    return null
  }
  const parsed = new URL(issueUrl)
  const org = parsed.pathname.split('/')[1]
  return org ? `${parsed.origin}/${org}/issue/${key}` : null
}

/** A card someone already finished or dropped: never moved or written on. */
export function isClosedCardState(type: string | null | undefined): boolean {
  return type === 'completed' || type === 'canceled'
}

/** The team's completed state: the first one on its board. */
export function completedCardState<T extends { type: string; position: number }>(
  states: readonly T[]
): T | null {
  return (
    states
      .filter((state) => state.type === 'completed')
      .toSorted((a, b) => a.position - b.position)[0] ?? null
  )
}

type ItemName = { number: number; title: string }

function named(item: ItemName): string {
  return `Item ${item.number} "${item.title}"`
}

function capped(text: string): string {
  return text.length > ITEM_CARD_PROOF_CAP ? `${text.slice(0, ITEM_CARD_PROOF_CAP)}...` : text
}

type ProofEvent = {
  kind: string
  actor: { kind: string; botId?: string }
  data: Record<string, unknown>
}

/** The proof a close posts: its own note, else the newest comment the item's own bot wrote (BAD-2033).
 *  The owner's and a teammate's comments are answers to the bot, never published on the card; with no
 *  bot comment the close posts its plain line alone. */
export function itemCardProof(
  note: string | undefined,
  newestFirst: readonly ProofEvent[],
  ownerBotId: string
): string | null {
  if (note?.trim()) {
    return note.trim()
  }
  for (const event of newestFirst) {
    const byItsBot = event.actor.kind === 'bot' && event.actor.botId === ownerBotId
    const text = byItsBot && event.kind === 'commented' ? event.data.text : undefined
    if (typeof text === 'string' && text.trim()) {
      return text.trim()
    }
  }
  return null
}

export function itemCardDoneComment(
  item: ItemName,
  proof: string | null,
  stillOpen: readonly number[]
): string {
  const head =
    stillOpen.length === 0
      ? `${named(item)} is done, so this card is done.`
      : `${named(item)} is done. This card stays open for ${openItems(stillOpen)}.`
  return proof ? `${head}\n\n${capped(proof)}` : head
}

export function itemCardWaitingComment(item: ItemName, note: string): string {
  return `${named(item)} is waiting: ${capped(note.trim())}`
}

export function openItems(numbers: readonly number[]): string {
  return numbers.length === 1
    ? `item ${numbers[0]}`
    : `items ${numbers.toSorted((a, b) => a - b).join(', ')}`
}

/** Why a close or wait posted nothing on the card that woke the bot's run (BAD-2033, as `orca linear
 *  comment` refuses there): the bot's reply is what goes there. */
export const ITEM_CARD_WOKEN_HERE =
  'this run was woken on it, so your reply there (orca bot reply) says it'

/** Whether this wait's note was already posted: an earlier move to Waiting with the same note. The
 *  newest such event is the move just made. */
export function isRepeatedWait(
  note: string,
  newestFirst: readonly { kind: string; data: Record<string, unknown> }[]
): boolean {
  const same = newestFirst.filter(
    (event) =>
      event.kind === 'status' &&
      event.data.to === 'waiting' &&
      typeof event.data.note === 'string' &&
      event.data.note.trim() === note.trim()
  )
  return same.length > 1
}

/** BAD-2034: the card lines an owner's status change answered with (`forkCards`); none from a host
 *  that has no cards to tell of, or from an older one. */
export function itemCardLinesOf(answer: unknown): string[] {
  const lines =
    typeof answer === 'object' && answer !== null && 'forkCards' in answer
      ? answer.forkCards
      : undefined
  return Array.isArray(lines)
    ? lines.filter((line): line is string => typeof line === 'string')
    : []
}

/** Whether any card line says something was not done, so the person is warned, not just told. */
export function itemCardLinesWarn(lines: readonly string[]): boolean {
  return lines.some((line) => / NOT | not posted| left as it is: only /.test(line))
}
