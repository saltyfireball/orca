// Automation makers (BAD-1129, FORK.md): who an `automation.create` or `automation.update` call is,
// proven by the transport and the owner token, never by what its params say.
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OwnerTokenStore } from '../owner-token/owner-token-store'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'

const BAD_TOKEN = 'The owner token is missing, wrong or revoked. Nothing was saved.'
const MAX_NAME = 200

export function forkAutomationMakerOfCaller(
  context: RpcContext,
  /** The caller's chat on this host (a paired client's claim names none). */
  callerChat: string | undefined,
  ownerToken: string | undefined,
  tokens: () => Pick<OwnerTokenStore, 'verify'>
): AutomationMaker {
  if (context.plugin) {
    return { kind: 'plugin', name: context.plugin.name.slice(0, MAX_NAME) }
  }
  if (isPersonCaller(context)) {
    return { kind: 'owner' }
  }
  if (ownerToken !== undefined) {
    if (!tokens().verify(ownerToken)) {
      console.warn('[owner-token] refused an automation save: the token did not match')
      throw new InvalidArgumentError(BAD_TOKEN)
    }
    return { kind: 'owner-token' }
  }
  if (callerChat) {
    const bot = botOfSession(context.runtime.bots, callerChat)
    return {
      kind: 'agent',
      ...(bot ? { bot: bot.name.slice(0, MAX_NAME), botId: bot.id.slice(0, MAX_NAME) } : {}),
      session: callerChat.slice(0, MAX_NAME)
    }
  }
  return { kind: 'service' }
}
