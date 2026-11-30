// Who an owner-panel write is: the owner on this computer, or a paired phone; an agent's CLI is refused.
import type { BotItemOwnerActor } from '../../../bots/bot-items-input'
import type { RpcContext } from '../core'
import { ownerOnly } from './bots-caller-gates'

const REFUSAL = 'Only your owner changes items this way, in Orca.'

export function ownerActor(context: RpcContext): BotItemOwnerActor {
  ownerOnly(context, REFUSAL)
  context.runtime.bots.assertEnabled()
  if (context.pairedDeviceId) {
    return { kind: 'owner', device: context.pairedDeviceId }
  }
  // Fork (BAD-1152): only this computer's own window is recorded as the window.
  return context.caller?.kind === 'desktop' ? { kind: 'owner', window: true } : { kind: 'owner' }
}
