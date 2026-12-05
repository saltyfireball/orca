// Automation makers (BAD-1129, BAD-1131, FORK.md): who an `automation.create`, `automation.update`
// or webhook edit call is, proven by the transport and the owner token, never by what its params say.
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OwnerTokenStore } from '../owner-token/owner-token-store'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import {
  forkDeputyMaker,
  forkDeputyMakerInScope,
  forkDeputyOfSession
} from '../deputy/deputy-grant'

const BAD_TOKEN = 'The owner token is missing, wrong or revoked. Nothing was saved.'
const MAX_NAME = 200

export function forkAutomationMakerOfCaller(
  context: RpcContext,
  /** The chat the params claim; only says an agent called, never which one. */
  claimedChat: string | undefined,
  ownerToken: string | undefined,
  tokens: () => Pick<OwnerTokenStore, 'verify'>
): AutomationMaker {
  if (context.plugin) {
    return { kind: 'plugin', name: context.plugin.name.slice(0, MAX_NAME) }
  }
  // BAD-1505: an act the owner's deputy relayed here, already checked by fork.deputy.act.
  const relayedDeputy = forkDeputyMakerInScope(undefined)
  if (relayedDeputy) {
    return relayedDeputy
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
  // The session the dispatcher verified from the CLI's own environment, not the params.
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (session) {
    // BAD-1505: the deputy bot's own chat, with the grant on, makes it for the owner.
    const deputy = forkDeputyOfSession(context)
    if (deputy) {
      return forkDeputyMaker(deputy, session)
    }
    const bot = botOfSession(context.runtime.bots, session)
    return {
      kind: 'agent',
      ...(bot ? { bot: bot.name.slice(0, MAX_NAME), botId: bot.id.slice(0, MAX_NAME) } : {}),
      session: session.slice(0, MAX_NAME)
    }
  }
  // A chat no binding vouches for (an older CLI, a WSL or SSH shell): an agent of no known bot.
  if (claimedChat && context.pairedDeviceId === undefined) {
    return { kind: 'agent' }
  }
  return { kind: 'service' }
}
