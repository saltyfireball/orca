// A bot item moves the Linear card it links (BAD-1111, FORK.md "An item closes its card"): `item done`
// moves the card to its team's completed state with the proof as a comment, once no other open item
// on this computer links it; a move to Waiting posts its note there once. Every write goes through
// this computer's Linear connection, as `orca linear` does. A Linear failure never undoes the item's
// own write: the answer says plainly what was not done on the card. Each comment follows `orca linear
// comment`'s two rules (BAD-2033): it ends with who asked when that wasn't the owner, and nothing is
// posted on the issue that woke the bot's run, where its reply goes.
import { isOpenBotItemStatus } from '../../../shared/bots/bot-items'
import {
  completedCardState,
  isBareItemCardKey,
  isClosedCardState,
  isRepeatedWait,
  itemCardDoneComment,
  itemCardKeys,
  itemCardProof,
  itemCardUrl,
  itemCardWaitingComment,
  ITEM_CARD_WOKEN_HERE,
  openItems
} from '../../../shared/fork/item-card'
import { BotItemError } from '../../bots/bot-item-error'
import {
  isSameLinearIssue,
  wakingLinearIssue,
  withAskedBy,
  type BotWriteTurn
} from '../../bots/bot-owner-writes'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { readBotWriteTurn } from '../../runtime/rpc/methods/bot-write-turn'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import type { RpcContext } from '../../runtime/rpc/core'
import type { RuntimeLinearCommands } from '../../runtime/integrations/linear/runtime-linear-connection-commands'

const CARD_CALL_MS = 30_000
const HISTORY = 200

type CardLinear = Pick<
  RuntimeLinearCommands,
  | 'resolveLinearAgentWriteTarget'
  | 'getLinearTeamStatesForWrite'
  | 'linearIssueSetState'
  | 'linearIssueAddComment'
>

export type ItemCardRuntime = { loadLinearCommands: () => Promise<CardLinear> }
type CardStore = Pick<BotItemsRemote, 'links' | 'eventsBefore' | 'forkItemsOnCard'>
type ItemName = { uid: string; number: number; title: string; owner: { botId: string } }
/** The bot turn that made the write, read only when a card is touched; null for the owner's own. */
type ReadTurn = () => Promise<BotWriteTurn | null>
type CardCall = {
  linear: CardLinear
  turn: BotWriteTurn | null
  signal: AbortSignal
}

function why(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.trim().replace(/[.\s]+$/, '') || 'Linear did not say why'
}

/** `item link` and `item add --link` take a bare card key: each becomes the card's URL. */
export async function forkResolveItemCardRefs(
  runtime: ItemCardRuntime,
  refs: readonly string[]
): Promise<string[]> {
  if (!refs.some(isBareItemCardKey)) {
    return [...refs]
  }
  const loaded = runtime.loadLinearCommands()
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
        const target = await linear.resolveLinearAgentWriteTarget(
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

/** After a write that closed an item as done or moved it to Waiting: what was done on its cards, one
 *  sentence a card; nothing when it links no card. */
export async function forkItemCardsAfterWrite(
  runtime: ItemCardRuntime,
  store: CardStore,
  item: ItemName,
  write: { status: string | undefined; note: string | undefined; unchanged?: boolean },
  readTurn: ReadTurn = async () => null
): Promise<{ forkCards?: string[] }> {
  if (write.unchanged || (write.status !== 'done' && write.status !== 'waiting')) {
    return {}
  }
  const keys = itemCardKeys(await store.links(item.uid))
  if (keys.length === 0) {
    return {}
  }
  const history = (await store.eventsBefore(item.uid, 0, HISTORY)).toReversed()
  const turn = await readTurn().catch((error: unknown) => {
    console.warn('[bots] could not read the turn for an item card comment', error)
    return null
  })
  const proof = itemCardProof(write.note, history, item.owner.botId)
  const lines =
    write.status === 'done'
      ? await doneOnCards(runtime, store, item, keys, proof, turn)
      : await waitingOnCards(runtime, item, keys, write.note, history, turn)
  return lines.length > 0 ? { forkCards: lines } : {}
}

async function doneOnCards(
  runtime: ItemCardRuntime,
  store: CardStore,
  item: ItemName,
  keys: readonly string[],
  proof: string | null,
  turn: BotWriteTurn | null
): Promise<string[]> {
  const lines: string[] = []
  for (const key of keys) {
    lines.push(await doneOnCard(runtime, store, item, key, proof, turn))
  }
  return lines
}

async function doneOnCard(
  runtime: ItemCardRuntime,
  store: CardStore,
  item: ItemName,
  key: string,
  proof: string | null,
  turn: BotWriteTurn | null
): Promise<string> {
  let moved: string | null = null
  try {
    const linear = await runtime.loadLinearCommands()
    const signal = AbortSignal.timeout(CARD_CALL_MS)
    const target = await linear.resolveLinearAgentWriteTarget({ input: key }, signal)
    const state = target.issue.state
    if (isClosedCardState(state?.type)) {
      return `Card ${key} is already ${state?.name ?? 'closed'}; left as it is.`
    }
    const stillOpen = (await store.forkItemsOnCard(key))
      .filter((other) => other.uid !== item.uid && isOpenBotItemStatus(other.status))
      .map((other) => other.number)
    const workspaceId = target.workspaceId
    if (stillOpen.length === 0) {
      const teamId = target.issue.team?.id
      const states = teamId
        ? await linear.getLinearTeamStatesForWrite(teamId, workspaceId, signal)
        : []
      const done = completedCardState(states)
      if (!done) {
        throw new Error('its team has no completed state')
      }
      await linear.linearIssueSetState({ input: key, workspaceId, to: done.id }, signal)
      moved = done.name
    }
    const body = itemCardDoneComment(item, proof, stillOpen)
    try {
      const posted = await commentOnCard({ linear, turn, signal }, target, key, body)
      if (!posted) {
        return moved
          ? `Card ${key} moved to ${moved}; nothing was posted on it: ${ITEM_CARD_WOKEN_HERE}.`
          : `Card ${key} stays open for other items; nothing was posted on it: ${ITEM_CARD_WOKEN_HERE}.`
      }
    } catch (error) {
      return moved
        ? `Card ${key} moved to ${moved}, but the proof was not posted on it: ${why(error)}.`
        : `Card ${key} stays open for other items, and this close was not posted on it: ${why(error)}.`
    }
    return moved
      ? `Card ${key} moved to ${moved}, with the proof as a comment.`
      : `Card ${key} stays open: ${openItems(stillOpen)} still ${stillOpen.length === 1 ? 'links' : 'link'} it.`
  } catch (error) {
    return moved
      ? `Card ${key} moved to ${moved}; the proof was not posted: ${why(error)}.`
      : `The item is closed, but card ${key} was NOT moved: ${why(error)}. Move it in Linear.`
  }
}

async function waitingOnCards(
  runtime: ItemCardRuntime,
  item: ItemName,
  keys: readonly string[],
  note: string | undefined,
  newestFirst: readonly { kind: string; data: Record<string, unknown> }[],
  turn: BotWriteTurn | null
): Promise<string[]> {
  if (!note?.trim() || isRepeatedWait(note, newestFirst)) {
    return []
  }
  const lines: string[] = []
  for (const key of keys) {
    try {
      const linear = await runtime.loadLinearCommands()
      const signal = AbortSignal.timeout(CARD_CALL_MS)
      const target = await linear.resolveLinearAgentWriteTarget({ input: key }, signal)
      if (isClosedCardState(target.issue.state?.type)) {
        lines.push(
          `Card ${key} is already ${target.issue.state?.name ?? 'closed'}; the wait was not posted.`
        )
        continue
      }
      const body = itemCardWaitingComment(item, note)
      const posted = await commentOnCard({ linear, turn, signal }, target, key, body)
      lines.push(
        posted
          ? `Posted the wait on card ${key}.`
          : `The wait was not posted on card ${key}: ${ITEM_CARD_WOKEN_HERE}.`
      )
    } catch (error) {
      lines.push(`The item is Waiting, but the wait was NOT posted on card ${key}: ${why(error)}.`)
    }
  }
  return lines
}

/** One comment on a card, by `orca linear comment`'s rules: false, posting nothing, on the issue that
 *  woke the bot's run; else the body ends with who asked when that wasn't the owner. */
async function commentOnCard(
  { linear, turn, signal }: CardCall,
  target: { issue: { identifier?: string }; workspaceId: string },
  key: string,
  body: string
): Promise<boolean> {
  const waking = wakingLinearIssue(turn)
  if (waking && isSameLinearIssue(waking, target.issue.identifier ?? key)) {
    return false
  }
  await linear.linearIssueAddComment(
    { input: key, workspaceId: target.workspaceId, body: withAskedBy(body, turn) },
    signal
  )
  return true
}

/** The hook in the item write handlers: the write's own answer, with what it did on its cards. */
export async function forkWithItemCards<T extends { item: ItemName }>(
  context: Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'pairedDeviceId'>,
  write: { status: string | undefined; note: string | undefined; outcome: { unchanged?: boolean } },
  written: Promise<T>
): Promise<T & { forkCards?: string[] }> {
  const result = await written
  const { runtime } = context
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId ?? undefined
  const cards = await forkItemCardsAfterWrite(
    runtime,
    runtime.botItems.store(),
    result.item,
    { status: write.status, note: write.note, unchanged: write.outcome.unchanged },
    () => readBotWriteTurn(runtime, sessionId, context.pairedDeviceId)
  )
  return { ...result, ...cards }
}
