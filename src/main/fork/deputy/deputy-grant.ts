// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): who, on this call, acts as the deputy.
// Either the deputy bot's own chat on this host (the session the dispatcher verified, never params),
// or the deputy's own host relaying an act here over its pairing. The grant is read from this host's
// settings on every call, so turning it off in Settings stops the next call.
import type { ForkRuntimeParts } from '../runtime-parts'
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  readForkDeputyGrant,
  type ForkDeputyActor,
  type ForkDeputyGrant
} from '../../../shared/fork/deputy'
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { isBotOwnChat } from '../../bots/chats/bot-own-chat'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'

const MAX_NAME = 200

type GrantContext = Pick<RpcContext, 'runtime' | 'orchestrationCaller'>

/** This host's grant, or null when off or the settings cannot be read. */
export function forkDeputyGrantOf(runtime: ForkRuntimeParts<{ host: 'requireStore' }>) {
  try {
    return readForkDeputyGrant(runtime.parts.host.requireStore().getSettings())
  } catch {
    return null
  }
}

function ownChatOf(context: GrantContext, sessionId: string): boolean {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId)
  if (!store || !record) {
    return false
  }
  try {
    return isBotOwnChat(record, context.runtime.parts.orchestration.getOrchestrationDb(), store)
  } catch {
    return false
  }
}

/** The deputy bot when this call comes from one of its own chats here (not a worker in its home, a
 *  look-around or tidy-up run), and the grant is on; null otherwise. */
export function forkDeputyOfSession(
  context: GrantContext,
  grant: ForkDeputyGrant | null = forkDeputyGrantOf(context.runtime)
): ForkDeputyActor | null {
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (!grant || !sessionId) {
    return null
  }
  const bot = botOfSession(context.runtime.parts.bots.records, sessionId)
  if (!bot || bot.id !== grant.botId) {
    return null
  }
  const look = context.runtime.parts.bots.lookAround
  if (look?.botOfLook(sessionId) || look?.botOfTidyUp?.(sessionId)) {
    return null
  }
  if (!ownChatOf(context, sessionId)) {
    return null
  }
  return {
    bot: bot.name.slice(0, MAX_NAME),
    botId: bot.id.slice(0, MAX_NAME),
    ...(grant.ownerName ? { ownerName: grant.ownerName } : {})
  }
}

/** A relayed act is taken only from a paired Orca's own runtime: never this host's CLI, a paired
 *  computer's CLI (which claims to be an agent), or a phone. */
export function forkDeputyRelayAllowed(
  context: Pick<RpcContext, 'caller' | 'clientKind' | 'plugin'>
): boolean {
  return (
    context.caller?.kind === 'paired-device' &&
    !isAgentRpcCaller(context.caller) &&
    context.clientKind !== 'mobile' &&
    !context.plugin
  )
}

const scope = new AsyncLocalStorage<ForkDeputyActor>()

/** Runs an action as the deputy, so the automation it saves records "BOT for OWNER". */
export function runAsForkDeputy<T>(actor: ForkDeputyActor, run: () => T): T {
  return scope.run(actor, run)
}

/** The maker an automation saved inside `runAsForkDeputy` records; null outside it. */
export function forkDeputyMakerInScope(session: string | undefined): AutomationMaker | null {
  const actor = scope.getStore()
  return actor ? forkDeputyMaker(actor, session) : null
}

export function forkDeputyMaker(actor: ForkDeputyActor, session?: string): AutomationMaker {
  return {
    kind: 'agent',
    bot: actor.bot,
    botId: actor.botId,
    ...(session ? { session: session.slice(0, MAX_NAME) } : {}),
    deputy: {
      ...(actor.ownerName ? { ownerName: actor.ownerName } : {}),
      ...(actor.host ? { host: actor.host.slice(0, MAX_NAME) } : {})
    }
  }
}
