// BAD-2141 (FORK.md "A chat is named only from its own process"): the general look-around guard reads
// the chat a call names, so a run that cleared ORCA_AGENT_SESSION_ID passed it. A writing call that no
// verified chat makes is asked of the process that sent it. The window, a phone and a paired computer
// are not asked, nor is anyone on a host whose bots never looked around or tidied up.
// Keep electron out of this file: orcad loads it.
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../bots/bot-look-around-policy'
import type { BotLookAroundStore } from '../../bots/look-around/bot-look-around-store'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { forkAskingChat } from './session-caller-process'

type LookAround = Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'> &
  Partial<Pick<BotLookAroundStore, 'hasRuns'>>

/** Throws when the process that makes this writing call is a look-around or tidy-up run. No promise
 *  where nothing is asked, so the handler starts in the same tick as before. */
export function forkRefuseLookAroundProcess(
  context: RpcContext,
  method: string
): Promise<void> | undefined {
  // Runtime test fakes may omit the store.
  const lookAround: LookAround | undefined = context.runtime.parts.bots.lookAround
  if (
    context.caller?.kind !== 'local-cli' ||
    !lookAround?.hasRuns?.() ||
    // Its process was checked against this id when the call was admitted (BAD-1132).
    sessionCallerOf(context.orchestrationCaller)
  ) {
    return undefined
  }
  return refuseRun(context, method, lookAround)
}

async function refuseRun(
  context: RpcContext,
  method: string,
  lookAround: LookAround
): Promise<void> {
  // Which chat runs where is read from the chat host's records.
  await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    context.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  )
  const chat = await forkAskingChat(context, undefined, method)
  if (!chat) {
    return
  }
  if (lookAround.botOfTidyUp(chat)) {
    throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
  }
  if (lookAround.botOfLook(chat)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}
