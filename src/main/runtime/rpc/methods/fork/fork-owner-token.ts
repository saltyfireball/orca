// Owner token (BAD-737, FORK.md): mint, revoke and read it from the owner's Settings (an agent's CLI is
// refused), and `orca bot item answer`, the one write it allows: the owner's comment on an item.
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  FORK_OWNER_ITEM_ANSWER_METHOD,
  FORK_OWNER_TOKEN_DEVICE,
  FORK_OWNER_TOKEN_MARK,
  FORK_OWNER_TOKEN_MINT_METHOD,
  FORK_OWNER_TOKEN_REVOKE_METHOD,
  FORK_OWNER_TOKEN_STATUS_METHOD,
  ForkOwnerItemAnswerParams,
  ForkOwnerTokenEmptyParams,
  type ForkOwnerItemAnswerResult
} from '../../../../../shared/fork/owner-token'
import {
  ownerTokenStoreFor,
  type OwnerTokenStore
} from '../../../../fork/owner-token/owner-token-store'
import { BotItemError } from '../../../../bots/items/bot-item-error'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import {
  FORK_OWNER_RELAY_ANSWER_METHOD,
  ForkOwnerRelayAnswerParams,
  hardGateRefusal,
  OWNER_HARD_GATES,
  ownerHardGates,
  ownerQuoteRefText,
  relayedAnswerText,
  type ForkOwnerRelayAnswerResult,
  type OwnerHardGate,
  type OwnerQuoteRef
} from '../../../../../shared/fork/owner-relay'
import { itemAskedAt, itemAskHardGates } from '../../../../fork/owner-token/owner-item-ask-gates'
import {
  OwnerQuoteError,
  readOwnerQuote,
  type OwnerQuote
} from '../../../../fork/owner-token/owner-quote-check'
import { ownerOnly } from '../bots/access/caller-gates'
import { ownerItemComment } from '../bots/items/owner-comment'
import { resolveItem } from '../bots/items/write-support'
import { botItemEventId, parseBotItemEventId } from '../../../../../shared/bots/items/bot-items'

const REFUSAL = 'Only your owner mints or revokes the owner token, in Settings > Blackfish.'
const BAD_TOKEN = 'The owner token is missing, wrong or revoked. Nothing was posted.'

/** The owner token's store in this app's data folder; BAD-1092's room methods check it too. */
export function ownerTokenStore(): OwnerTokenStore {
  return ownerTokenStoreFor(getAppEnvironment().getPath('userData'))
}

export const forkOwnerTokenMethods = (tokens: () => OwnerTokenStore = ownerTokenStore) => [
  defineMethod({
    name: FORK_OWNER_TOKEN_STATUS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkOwnerTokenEmptyParams,
    handler: async (_params, context) => {
      ownerOnly(context, REFUSAL)
      return await tokens().status()
    }
  }),
  defineMethod({
    name: FORK_OWNER_TOKEN_MINT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkOwnerTokenEmptyParams,
    handler: async (_params, context) => {
      ownerOnly(context, REFUSAL)
      const minted = await tokens().mint()
      console.info('[owner-token] minted a new owner token; any earlier one stops working')
      return minted
    }
  }),
  defineMethod({
    name: FORK_OWNER_TOKEN_REVOKE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkOwnerTokenEmptyParams,
    handler: async (_params, context) => {
      ownerOnly(context, REFUSAL)
      const revoked = await tokens().revoke()
      console.info('[owner-token] revoked the owner token')
      return { revoked }
    }
  }),
  defineMethod({
    name: FORK_OWNER_ITEM_ANSWER_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkOwnerItemAnswerParams,
    handler: async (params, context): Promise<ForkOwnerItemAnswerResult> => {
      const { result } = await answerByOwnerToken(tokens(), params, context, {
        plain: params.plain,
        comment: (text, quote, held) =>
          `${text.trimEnd()}\n\n${FORK_OWNER_TOKEN_MARK}${quote ? `\n_The owner's own words, ${ownerQuoteRefText(quote)}._` : ''}${held ? `\n_${heldPlainLine(held)}_` : ''}`
      })
      return result
    }
  }),
  // BAD-1503: the same answer, relayed by a bot and marked as its relay.
  defineMethod({
    name: FORK_OWNER_RELAY_ANSWER_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkOwnerRelayAnswerParams,
    handler: async (params, context): Promise<ForkOwnerRelayAnswerResult> => {
      const quoted = (quote: OwnerQuote | null) => quote !== null || params.ownerQuote === true
      const { result, hardGates, quote } = await answerByOwnerToken(tokens(), params, context, {
        relayedBy: params.relayedBy,
        comment: (text, owner) =>
          relayedAnswerText({
            text,
            relayedBy: params.relayedBy,
            quoted: quoted(owner),
            ...(owner ? { quote: owner } : {})
          })
      })
      return { ...result, hardGates, quoted: quoted(quote), ...(quote ? { quote } : {}) }
    }
  })
]

export const FORK_OWNER_TOKEN_METHODS = forkOwnerTokenMethods()

type TokenAnswer = {
  ownerToken: string
  item: string
  text: string
  botId?: string
  questionId?: string
  requestId?: string
  ownerQuote?: true
  ownerMessage?: OwnerQuoteRef
}

/** BAD-1583: what a plain comment on a hard-gated item says about the ask it leaves open. */
function heldPlainLine(gates: readonly OwnerHardGate[]): string {
  return `A plain comment: it answers nothing, and the hard-gated ask (${gates.join(', ')}) is still open for the owner to answer.`
}

/** BAD-1624: the question id in its written form (`e41`), never a bare number a message may hold. */
function askQuestionId(given: string | undefined, open: number | null): string | null {
  const event = given !== undefined ? parseBotItemEventId(given) : open
  return event !== null ? botItemEventId(event) : (given ?? null)
}

/** BAD-1545: a hard gate needs the owner's message, read here; the flag alone passes nothing. */
async function ownerQuoteFor(
  params: TokenAnswer,
  context: RpcContext,
  gates: readonly OwnerHardGate[],
  ask: {
    askedAt: () => Promise<number>
    relayedBy?: string
    number: number
    uid: string
    questionId: string | null
  }
): Promise<OwnerQuote | null> {
  if (gates.length === 0) {
    return null
  }
  if (!params.ownerMessage) {
    console.warn(`[owner-token] refused an answer to item ${ask.number}: a hard gate`)
    throw new BotItemError('invalid_argument', hardGateRefusal(gates))
  }
  try {
    return await readOwnerQuote({
      bots: context.runtime.parts.bots.records,
      ref: params.ownerMessage,
      ...(ask.relayedBy !== undefined ? { relayedBy: ask.relayedBy } : {}),
      askedAt: await ask.askedAt(),
      text: params.text,
      names: { item: ask.number, ids: ask.questionId ? [ask.questionId] : [] },
      ask: {
        key: `item ${ask.uid} ${ask.questionId ?? ''}`,
        label: `item #${ask.number}${ask.questionId ? ` question ${ask.questionId}` : ''}`
      }
    })
  } catch (error) {
    if (error instanceof OwnerQuoteError) {
      console.warn(`[owner-token] refused a quote for item ${ask.number}: ${error.message}`)
      throw new BotItemError('invalid_argument', error.message)
    }
    throw error
  }
}

/** The owner's comment by owner token. An answer to a hard-gate ask (BAD-1503) must carry the owner's
 *  own words (`ownerQuote`). A plain comment answers nothing: on a hard-gated item (BAD-1583) it is
 *  stored, marked as plain, the item keeps waiting, and the result says the ask is still open. */
async function answerByOwnerToken(
  store: OwnerTokenStore,
  params: TokenAnswer,
  context: RpcContext,
  how: {
    plain?: true
    relayedBy?: string
    comment: (text: string, quote: OwnerQuote | null, held: OwnerHardGate[] | null) => string
  }
): Promise<{
  result: ForkOwnerItemAnswerResult
  hardGates: OwnerHardGate[]
  quote: OwnerQuote | null
}> {
  if (!(await store.verify(params.ownerToken))) {
    console.warn('[owner-token] refused an item answer: the token did not match')
    throw new InvalidArgumentError(BAD_TOKEN)
  }
  const { runtime } = context
  runtime.parts.bots.records.assertEnabled()
  const items = runtime.parts.bots.botItems.store()
  const item = await resolveItem(items, params.item)
  if (params.botId !== undefined && item.ownerBotId !== params.botId) {
    throw new BotItemError(
      'invalid_argument',
      `Item ${item.number} belongs to another bot. Nothing was posted.`
    )
  }
  // BAD-1545: the gate reads the ask and the answer; BAD-1583: a plain comment too.
  const asked = await itemAskHardGates(items, item, params.questionId)
  const answered = ownerHardGates([params.text])
  const hardGates = OWNER_HARD_GATES.filter(
    (gate) => asked.includes(gate) || answered.includes(gate)
  )
  const held = how.plain && hardGates.length > 0 ? hardGates : null
  const quote = held
    ? null
    : await ownerQuoteFor(params, context, hardGates, {
        askedAt: () => itemAskedAt(items, item, params.questionId),
        number: item.number,
        uid: item.uid,
        questionId: askQuestionId(params.questionId, item.questionEvent),
        ...(how.relayedBy !== undefined ? { relayedBy: how.relayedBy } : {})
      })
  const { eventId } = await ownerItemComment(
    {
      item: item.uid,
      text: how.comment(params.text, quote, held),
      ...(params.questionId !== undefined ? { questionId: params.questionId } : {}),
      ...(how.plain ? { plain: true as const } : {}),
      ...(params.requestId !== undefined ? { requestId: params.requestId } : {})
    },
    context,
    { kind: 'owner', device: FORK_OWNER_TOKEN_DEVICE },
    held ? { keepWaiting: true } : {}
  )
  const after = await resolveItem(items, item.uid)
  const owner =
    runtime.parts.bots.records.list().find((bot) => bot.id === after.ownerBotId)?.name ?? null
  console.info(
    `[owner-token] item ${after.number} (${owner ?? after.ownerBotId}) answered via owner token, event ${eventId ?? 'none'}`
  )
  return {
    result: {
      eventId,
      item: { number: after.number, status: after.status, owner },
      ...(held ? { heldAsk: { hardGates: held, note: heldPlainLine(held) } } : {})
    },
    hardGates,
    quote
  }
}
