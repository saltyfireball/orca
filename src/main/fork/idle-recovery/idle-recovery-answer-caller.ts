// BAD-1484 (FORK.md "Owner-only actions need a person"): `orca inbox answer` and `orca inbox pause
// --resume` from an agent. The Decision inbox lifts a loop or spend-cap pause on an answer or a
// Resume of a guard's row, so an agent's call there was a second door around BAD-1443. Now an
// agent's Resume or answer of a row a guard paused waits for a person (refused with no window), an
// agent's answer is refused while Pause all is engaged, and an agent's answer that goes is marked as
// the agent's (BAD-1390's sender and first line), never the person's. The Orca window, a phone and
// a person's plain terminal answer and resume as before; listing stays open.
// BAD-1584: an agent's Resume of a chat a person paused in the inbox waits for a person too.
// BAD-1626: so does an agent's answer or Pause on another feature's row (a source): the answer
// continues a bot room held at its hop limit, the Pause clears a contract or babysitter row.
import type {
  ForkIdleRecoveryAnswerRequest,
  ForkIdleRecoveryAnswerResult,
  ForkIdleRecoveryPauseRequest,
  ForkIdleRecoveryPauseResult
} from '../../../shared/fork/idle-recovery-wire'
import type { ForkAgentSendCallerParams } from '../../../shared/fork/agent-send-caller'
import type { RpcContext } from '../../runtime/rpc/core'
import { forkAgentGuardIsPaused } from '../agent-guards/agent-guards-service'
import {
  forkAgentCaller,
  forkAgentMessage,
  forkAgentPauseAllLine
} from '../agent-send-caller/agent-send-caller'
import { forkRequireOwnerPerson } from '../pairing-person/pairing-person-rpc'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import {
  answerIdleRecoveryChat,
  idleRecoveryChatIsPaused,
  setIdleRecoveryPaused
} from './idle-recovery-service'

type CallerContext = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
>

const COMMAND = 'orca inbox answer'

/** A row an agent guard paused: the inbox's answer or Resume of it lifts the pause. */
const guardPaused = (request: { chatId: string; source?: string }): boolean =>
  !request.source && forkAgentGuardIsPaused(request.chatId)

const SOURCE_ROW: Record<NonNullable<ForkIdleRecoveryPauseRequest['source']>, string> = {
  hops: 'a bot room chain held at its hop limit',
  contract: 'a completion contract row',
  babysit: "the PR babysitter's row",
  nudge: "a PR nudge's row",
  goal: "a goal loop's row",
  'pr-loop': "a PR loop's row",
  'orchestration-db': 'the orchestration database set-aside row',
  'blocked-action': 'a chat stopped by an action Auto mode blocked',
  'message-limit': 'an automation past its hourly limit of group messages',
  'wake-limit': 'a chat held at its wake limit'
}

/** BAD-1626: an agent's answer or Pause on another feature's row waits for a person. */
async function requirePersonForSource(
  ctx: CallerContext,
  params: {
    chatId: string
    source?: ForkIdleRecoveryPauseRequest['source']
  } & ForkAgentSendCallerParams,
  command: string
): Promise<void> {
  if (params.source) {
    await forkRequireOwnerPerson(
      ctx,
      'inbox-source',
      params,
      `Agent ${params.chatId}: ${SOURCE_ROW[params.source]} (${command}).`
    )
  }
}

/** `fork.idleRecovery.pause`: an agent's Resume of a paused row waits for a person, whoever paused it. */
export async function forkInboxSetPaused(
  params: ForkIdleRecoveryPauseRequest & ForkAgentSendCallerParams,
  ctx: CallerContext
): Promise<ForkIdleRecoveryPauseResult> {
  if (!params.paused && !params.source) {
    const action = guardPaused(params)
      ? 'guard-resume'
      : idleRecoveryChatIsPaused(params.chatId)
        ? 'inbox-resume'
        : null
    if (action) {
      await forkRequireOwnerPerson(
        ctx,
        action,
        params,
        `Agent ${params.chatId} (orca inbox pause --resume).`
      )
    }
  }
  if (params.paused) {
    await requirePersonForSource(ctx, params, 'orca inbox pause')
  }
  return setIdleRecoveryPaused(params)
}

/** `fork.idleRecovery.answer`: a person's answer as before; an agent's as the agent's, or refused. */
export async function forkInboxAnswer(
  params: ForkIdleRecoveryAnswerRequest & ForkAgentSendCallerParams,
  ctx: CallerContext
): Promise<ForkIdleRecoveryAnswerResult> {
  const agent = await forkAgentCaller(ctx, params)
  if (!agent) {
    return answerIdleRecoveryChat(params)
  }
  const paused = forkPauseAllRefusal()
  if (paused) {
    throw new Error(forkAgentPauseAllLine(agent, COMMAND, paused))
  }
  await requirePersonForSource(ctx, params, COMMAND)
  if (guardPaused(params)) {
    await forkRequireOwnerPerson(
      ctx,
      'guard-resume',
      params,
      `Agent ${params.chatId}: an answer from another agent, which lifts its pause (orca inbox answer).`
    )
  }
  const body = await forkAgentMessage(ctx, params, agent, COMMAND)
  return answerIdleRecoveryChat(params, { body })
}
