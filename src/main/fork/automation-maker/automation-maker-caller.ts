// Automation makers (BAD-1129, BAD-1131, FORK.md): who an `automation.create`, `automation.update`
// or webhook edit call is, proven by the transport and the owner token, never by what its params say.
import type { AutomationMaker, AutomationMakerMachine } from '../../../shared/fork/automation-maker'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import type { OwnerTokenStore } from '../owner-token/owner-token-store'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { botShareGivenName } from '#shared/bots/chats/bot-home-of'
import { actingShareScopeOf } from '../../bots/team-share/teammate-view-caller'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import {
  forkDeputyMaker,
  forkDeputyMakerInScope,
  forkDeputyOfSession
} from '../deputy/deputy-grant'
import { forkSocketCallerAgent } from '../pairing-person/pairing-person-gate'

const BAD_TOKEN = 'The owner token is missing, wrong or revoked. Nothing was saved.'
const MAX_NAME = 200

export async function forkAutomationMakerOfCaller(
  context: RpcContext,
  /** The chat the params claim; only says an agent called, never which one. A paired computer's
   *  claim names a chat there, recorded as its report. */
  claimedChat: string | undefined,
  ownerToken: string | undefined,
  tokens: () => Pick<OwnerTokenStore, 'verify'>
): Promise<AutomationMaker> {
  // BAD-1499: every maker says which computer its call came from.
  const machine = machineOf(context)
  if (context.plugin) {
    return { kind: 'plugin', name: context.plugin.name.slice(0, MAX_NAME), machine }
  }
  // BAD-1505: an act the owner's deputy relayed here, already checked by fork.deputy.act.
  const relayedDeputy = forkDeputyMakerInScope(undefined)
  if (relayedDeputy) {
    return relayedDeputy
  }
  // BAD-2323: a teammate's window is a person's too, but never the owner.
  const teammate = actingShareScopeOf(context.callerScope)
  if (teammate) {
    const bot = context.runtime.parts.bots.records.list().find(({ id }) => id === teammate.botId)
    return {
      kind: 'teammate',
      account: teammate.accountId.slice(0, MAX_NAME),
      name: botShareGivenName(bot ?? {}, teammate.accountId).slice(0, MAX_NAME),
      machine
    }
  }
  if (isPersonCaller(context)) {
    return { kind: 'owner', machine }
  }
  if (ownerToken !== undefined) {
    if (!(await tokens().verify(ownerToken))) {
      console.warn('[owner-token] refused an automation save: the token did not match')
      throw new InvalidArgumentError(BAD_TOKEN)
    }
    return { kind: 'owner-token', machine }
  }
  // The session the dispatcher verified from the CLI's own environment, not the params.
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (session) {
    // BAD-1505: the deputy bot's own chat, with the grant on, makes it for the owner.
    const deputy = forkDeputyOfSession(context)
    if (deputy) {
      return { ...forkDeputyMaker(deputy, session), machine }
    }
    const bot = botOfSession(context.runtime.parts.bots.records, session)
    return {
      kind: 'agent',
      ...(bot ? { bot: bot.name.slice(0, MAX_NAME), botId: bot.id.slice(0, MAX_NAME) } : {}),
      session: session.slice(0, MAX_NAME),
      machine
    }
  }
  // A chat no binding vouches for (an older CLI, a WSL or SSH shell): an agent of no known bot.
  if (claimedChat && context.pairedDeviceId === undefined) {
    return { kind: 'agent', machine }
  }
  // BAD-1499: a paired computer's agent CLI (its pairing says so, or it names a chat there).
  if (machine.kind === 'paired' && (claimedChat || isAgentRpcCaller(context.caller))) {
    return {
      kind: 'agent',
      ...(claimedChat ? { session: claimedChat.slice(0, MAX_NAME) } : {}),
      machine
    }
  }
  // BAD-1858: no chat named. An agent that cleared its environment (`env -i orca ...`) is still found
  // by the process walk the owner checks use (BAD-1731, BAD-1761, BAD-1821): an agent of no known bot.
  if (context.caller?.kind === 'local-cli' && (await forkSocketCallerAgent(context))) {
    return { kind: 'agent', machine }
  }
  return { kind: 'service', machine }
}

/** This computer by its name, or the paired one the call came through, by its pairing. */
function machineOf(context: RpcContext): AutomationMakerMachine {
  const deviceId = context.pairedDeviceId
  if (deviceId === undefined) {
    const name = readName(() => context.runtime.parts.host.readMachineName())
    return { kind: 'this', ...(name ? { name } : {}) }
  }
  const name = readName(() => context.runtime.parts.host.pairedDeviceName(deviceId))
  return { kind: 'paired', deviceId: deviceId.slice(0, MAX_NAME), ...(name ? { name } : {}) }
}

function readName(read: () => string | null | undefined): string | null {
  try {
    return read()?.trim().slice(0, MAX_NAME) || null
  } catch {
    // A name that can't be read leaves the machine unnamed, never the save failed.
    return null
  }
}
