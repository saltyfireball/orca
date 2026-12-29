// The item write handlers' hooks for an item's Linear card (BAD-1111, FORK.md "An item closes its
// card"): `item link` / `item add --link` take a card key, the links made from one are the item's work
// cards (BAD-2035), and a write that closes or waits an item answers with what it did on them.
import { isBareItemCardKey, itemCardUrl } from '../../../shared/fork/item-card'
import { BotItemError } from '../../bots/items/bot-item-error'
import type { BotItemWriteOutcome } from '../../bots/items/bot-items-input'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'
import { readBotWriteTurn } from '../../runtime/rpc/methods/bots/access/write-turn'
import type { BotItemWriter } from '../../runtime/rpc/methods/bots/items/items-caller'
import {
  writeResult,
  type BotItemWriteResult
} from '../../runtime/rpc/methods/bots/items/write-support'
import { forkItemCardsAfterWrite, why, type ItemCardRuntime } from './item-card-sync'

const CARD_CALL_MS = 30_000

/** `item link` and `item add --link` take a bare card key: each becomes the card's URL. */
export async function forkResolveItemCardRefs(
  runtime: ItemCardRuntime,
  refs: readonly string[]
): Promise<string[]> {
  if (!refs.some(isBareItemCardKey)) {
    return [...refs]
  }
  const loaded = runtime.parts.commands.loadLinearCommands()
  // Each key reports its own failure, a missing connection included.
  loaded.catch(() => undefined)
  return Promise.all(
    refs.map(async (ref) => {
      if (!isBareItemCardKey(ref)) {
        return ref
      }
      const key = ref.trim()
      try {
        const linear = await loaded
        const target = await linear.read.resolveLinearAgentWriteTarget(
          { input: key },
          AbortSignal.timeout(CARD_CALL_MS)
        )
        const url = itemCardUrl(target.issue.url)
        if (!url) {
          throw new Error(`Linear gave no issue link for ${key}`)
        }
        return url
      } catch (error) {
        throw new BotItemError(
          'invalid_argument',
          `${key} looks like a Linear card, but this computer's Linear could not read it (${why(error)}). Nothing was linked. Link the card's URL, or a file named ${key} as file:${key}.`
        )
      }
    })
  )
}

/** BAD-2035: marks as the item's work cards the links `item link` / `item add --link` (and so
 *  `worker-start --item --card`) made from a bare card key; a URL linked as it is stays a reference. */
export async function forkMarkItemCardLinks(
  store: Pick<BotItemsRemote, 'forkMarkItemCards'>,
  uid: string,
  requested: readonly string[],
  resolved: readonly string[]
): Promise<void> {
  const urls = resolved.filter((_, index) => isBareItemCardKey(requested[index] ?? ''))
  if (urls.length > 0) {
    await store.forkMarkItemCards(uid, urls)
  }
}

/** The hook in the item write handlers: the write's own answer (`writeResult`), with what it did on
 *  the item's cards. */
export async function forkWithItemCards(
  context: Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'pairedDeviceId'> &
    Parameters<typeof writeResult>[0],
  write: { status: string | undefined; note: string | undefined },
  outcome: BotItemWriteOutcome,
  writer: BotItemWriter
): Promise<BotItemWriteResult & { forkCards?: string[] }> {
  const result = await writeResult(context, outcome, writer)
  // An answer with no item (upstream's own tests stub the write's answer) has no card to read.
  if (!result?.item) {
    return result
  }
  const { runtime } = context
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined
  const cards = await forkItemCardsAfterWrite(
    runtime,
    runtime.parts.bots.botItems.store(),
    result.item,
    { status: write.status, note: write.note, unchanged: outcome.unchanged },
    () => readBotWriteTurn(runtime, sessionId, context.pairedDeviceId)
  )
  return { ...result, ...cards }
}

type OwnerTarget = { uid: string; number: number; title: string; ownerBotId: string }

/** BAD-2034: the owner's Done or Waiting from the desktop Items panel or the phone
 *  (`bots.items.owner.status`) does on each changed item's cards what the bot's own does. Done posts
 *  the bot's proof, never the owner's close reason; Waiting posts what it waits on. Only the owner: a
 *  teammate on a shared bot leaves the cards as they are, and the answer says so. */
export async function forkOwnerItemCards(
  context: Pick<RpcContext, 'runtime'>,
  actor: { person?: unknown },
  items: readonly OwnerTarget[],
  written: readonly ({ eventId: number | null } | undefined)[],
  params: { status: string; note?: string }
): Promise<{ forkCards?: string[] }> {
  if (params.status !== 'done' && params.status !== 'waiting') {
    return {}
  }
  const { runtime } = context
  const store = runtime.parts.bots.botItems.store()
  const changed = items.filter((_, index) => written[index]?.eventId != null)
  if (changed.length === 0) {
    return {}
  }
  // BAD-2069: one read however many items the owner closes at once.
  const cards = await store.forkItemCards(changed.map((item) => item.uid))
  const lines: string[] = []
  for (const item of changed) {
    const urls = cards[item.uid]
    if (!urls) {
      continue
    }
    if (actor.person) {
      lines.push(
        `Item ${item.number}'s card was left as it is: only the bot's owner moves it from here.`
      )
      continue
    }
    const named = { ...item, owner: { botId: item.ownerBotId } }
    const note = params.status === 'waiting' ? params.note : undefined
    const done = await forkItemCardsAfterWrite(
      runtime,
      store,
      named,
      { status: params.status, note },
      undefined,
      urls
    )
    lines.push(...(done.forkCards ?? []))
  }
  return lines.length > 0 ? { forkCards: lines } : {}
}
