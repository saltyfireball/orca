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
import { OwnerTokenStore } from '../../../../fork/owner-token/owner-token-store'
import { BotItemError } from '../../../../bots/bot-item-error'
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
import { ownerOnly } from '../bots-caller-gates'
import { ownerItemComment } from '../bots-items-owner-comment'
import { resolveItem } from '../bots-items-write-support'

const REFUSAL = 'Only your owner mints or revokes the owner token, in Settings > Blackfish.'
const BAD_TOKEN = 'The owner token is missing, wrong or revoked. Nothing was posted.'

let defaultStore: OwnerTokenStore | null = null

/** The owner token's store in this app's data folder; BAD-1092's room methods check it too. */
export function ownerTokenStore(): OwnerTokenStore {
  defaultStore ??= new OwnerTokenStore(getAppEnvironment().getPath('userData'))
  return defaultStore
}

export const forkOwnerTokenMethods = (tokens: () => OwnerTokenStore = ownerTokenStore) => [
  defineMethod({
    name: FORK_OWNER_TOKEN_STATUS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: ForkOwnerTokenEmptyParams,
    handler: async (_params, context) => {
      ownerOnly(context, REFUSAL)
      return tokens().status()
    }
  }),
  defineMethod({
    name: FORK_OWNER_TOKEN_MINT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: ForkOwnerTokenEmptyParams,
    handler: async (_params, context) => {
      ownerOnly(context, REFUSAL)
      const minted = tokens().mint()
      console.info('[owner-token] minted a new owner token; any earlier one stops working')
      return minted
    }
  }),
  defineMethod({
    name: FORK_OWNER_TOKEN_REVOKE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: ForkOwnerTokenEmptyParams,
    handler: async (_params, context) => {
      ownerOnly(context, REFUSAL)
      const revoked = tokens().revoke()
      console.info('[owner-token] revoked the owner token')
      return { revoked }
    }
  }),
  defineMethod({
    name: FORK_OWNER_ITEM_ANSWER_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: ForkOwnerItemAnswerParams,
    handler: async (params, context): Promise<ForkOwnerItemAnswerResult> => {
      const { result } = await answerByOwnerToken(tokens(), params, context, {
        plain: params.plain,
        comment: (text, quote) =>
          `${text.trimEnd()}\n\n${FORK_OWNER_TOKEN_MARK}${quote ? `\n_The owner's own words, ${ownerQuoteRefText(quote)}._` : ''}`
      })
      return result
    }
  }),
  // BAD-1503: the same answer, relayed by a bot and marked as its relay.
  defineMethod({
    name: FORK_OWNER_RELAY_ANSWER_METHOD,
    permission: 'workspace',
    share: 'not-shared',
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

/** BAD-1545: a hard gate needs the owner's message, read here; the flag alone passes nothing. */
async function ownerQuoteFor(
  params: TokenAnswer,
  context: RpcContext,
  gates: readonly OwnerHardGate[],
  ask: { askedAt: () => Promise<number>; relayedBy?: string; number: number }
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
      bots: context.runtime.bots,
      ref: params.ownerMessage,
      ...(ask.relayedBy !== undefined ? { relayedBy: ask.relayedBy } : {}),
      askedAt: await ask.askedAt(),
      text: params.text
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
 *  own words (`ownerQuote`); a plain comment answers nothing, so it is never held back. */
async function answerByOwnerToken(
  store: OwnerTokenStore,
  params: TokenAnswer,
  context: RpcContext,
  how: {
    plain?: true
    relayedBy?: string
    comment: (text: string, quote: OwnerQuote | null) => string
  }
): Promise<{
  result: ForkOwnerItemAnswerResult
  hardGates: OwnerHardGate[]
  quote: OwnerQuote | null
}> {
  if (!store.verify(params.ownerToken)) {
    console.warn('[owner-token] refused an item answer: the token did not match')
    throw new InvalidArgumentError(BAD_TOKEN)
  }
  const { runtime } = context
  runtime.bots.assertEnabled()
  const items = runtime.botItems.store()
  const item = await resolveItem(items, params.item)
  if (params.botId !== undefined && item.ownerBotId !== params.botId) {
    throw new BotItemError(
      'invalid_argument',
      `Item ${item.number} belongs to another bot. Nothing was posted.`
    )
  }
  // BAD-1545: the gate reads the ask and the answer.
  const asked = how.plain ? [] : await itemAskHardGates(items, item, params.questionId)
  const answered = how.plain ? [] : ownerHardGates([params.text])
  const hardGates = OWNER_HARD_GATES.filter(
    (gate) => asked.includes(gate) || answered.includes(gate)
  )
  const quote = await ownerQuoteFor(params, context, hardGates, {
    askedAt: () => itemAskedAt(items, item, params.questionId),
    number: item.number,
    ...(how.relayedBy !== undefined ? { relayedBy: how.relayedBy } : {})
  })
  const { eventId } = await ownerItemComment(
    {
      item: item.uid,
      text: how.comment(params.text, quote),
      ...(params.questionId !== undefined ? { questionId: params.questionId } : {}),
      ...(how.plain ? { plain: true as const } : {}),
      ...(params.requestId !== undefined ? { requestId: params.requestId } : {})
    },
    context,
    { kind: 'owner', device: FORK_OWNER_TOKEN_DEVICE }
  )
  const after = await resolveItem(items, item.uid)
  const owner = runtime.bots.list().find((bot) => bot.id === after.ownerBotId)?.name ?? null
  console.info(
    `[owner-token] item ${after.number} (${owner ?? after.ownerBotId}) answered via owner token, event ${eventId ?? 'none'}`
  )
  return {
    result: { eventId, item: { number: after.number, status: after.status, owner } },
    hardGates,
    quote
  }
}
