// Fork BAD-747 (FORK.md): the phone's item step call, kept out of upstream's bot-item-operations.ts
// (v1.4.314 merge, max-lines). It writes through that file's `write`, so its outcome reads the same.
import type { BotItem } from '../../../../../src/shared/bots/items/bot-items'
import * as z from 'zod'
import { write, type BotItemWriteOutcome } from '../../../bots/items/bot-item-operations'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

const itemStep = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.items.owner.step',
    method: 'bots.items.owner.step',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-item-step', z.unknown())
  })
)

/** Fork BAD-747: ticks, unticks or fails one step of the item's current set. `set` is the steps event the
 *  phone showed, so a newer set is refused rather than marked. The last tick mails the bot's chat once. */
export function markBotItemStep(
  client: RpcClient,
  item: Pick<BotItem, 'uid' | 'steps'>,
  index: number,
  state: 'open' | 'done' | 'failed',
  error?: string
): Promise<BotItemWriteOutcome> {
  return write(async () => {
    const reply = await itemStep.request(
      client,
      {
        item: item.uid,
        set: item.steps?.eventId ?? '',
        index,
        state,
        ...(error ? { error } : {})
      },
      { failWhenDisconnected: true }
    )
    try {
      itemStep.interpret(reply)
      return null
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  })
}
