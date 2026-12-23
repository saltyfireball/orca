// BAD-1132 (FORK.md "A chat is named only from its own process"): a tool process several chats share
// can run below another chat's agent (the one that started it), so its place in the process tree does
// not say whose tool it is. The orca CLI there trades its session's own token for that chat's
// identity first; the process that traded is remembered as that chat's.
import type { RpcContext } from '../../runtime/rpc/core'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

const MAX_TRADED = 4096
/** By process id, with its start time, since an id is used again. */
const traded = new Map<number, { sessionId: string; startedAt: number | null }>()

/** Upstream hook (`agentSession.toolCaller`): notes the CLI process a token was traded by. */
export async function forkNoteToolTokenTraded(
  ctx: Pick<RpcContext, 'forkSocketPeerPid'>,
  env: Readonly<Record<string, string>> | null
): Promise<void> {
  const sessionId = env?.[ORCA_AGENT_SESSION_ID_ENV]
  const pid = sessionId ? await ctx.forkSocketPeerPid?.() : null
  if (!sessionId || !pid) {
    return
  }
  const startedAt = await readProcessStartTimeMs(pid)
  traded.delete(pid)
  traded.set(pid, { sessionId, startedAt })
  if (traded.size > MAX_TRADED) {
    traded.delete(traded.keys().next().value!)
  }
}

/** The chat whose token this very process traded, if any. */
export async function forkToolTokenChatOf(pid: number): Promise<string | undefined> {
  const trade = traded.get(pid)
  return trade && (await readProcessStartTimeMs(pid)) === trade.startedAt
    ? trade.sessionId
    : undefined
}
