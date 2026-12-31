// Fork (BAD-2324): the calls of a run that did not do their work, so its heading does not claim them.
import { agentJournalToolCallLifecycle } from '../agent-session/journal/agent-journal-tool-call-lifecycle'
import type { NativeChatBlock, NativeChatToolCallBlock } from '../native-chat/native-chat-types'
import { companionDiffCallId } from '../native-chat/tools/native-chat-companion-diff'
import { isShellActivityToolCall } from '../native-chat/tools/native-chat-tool-icon'
import {
  pairToolBlocks,
  type NativeChatToolPair
} from '../native-chat/tools/native-chat-tool-pairs'

const NONE: ReadonlySet<NativeChatToolCallBlock> = new Set()
/** Agents that keep no exit code on the call write it in the output. */
const EXITED = /^Exit code \d+|exited with code \d+/m

function isUndone({ call, result }: NativeChatToolPair): boolean {
  if (!call) {
    return false
  }
  const lifecycle = agentJournalToolCallLifecycle(call)
  if (lifecycle === 'interrupted') {
    return true
  }
  if (lifecycle !== 'failed' && result?.isError !== true) {
    return false
  }
  // A command that ran and failed still ran; one that was declined never exited.
  return !(
    isShellActivityToolCall(call) &&
    // Codex gives a command it stopped the exit code -1.
    ((call.exitCode !== undefined && call.exitCode !== -1) ||
      (result !== undefined && EXITED.test(result.output)))
  )
}

/** Declined, stopped and failed calls. A call still open is not one: it may yet do its work. */
export function forkUndoneToolCalls(
  blocks: readonly NativeChatBlock[]
): ReadonlySet<NativeChatToolCallBlock> {
  if (
    !blocks.some((block) =>
      block.type === 'tool-call'
        ? block.state === 'failed'
        : block.type === 'tool-result' && block.isError
    )
  ) {
    return NONE
  }
  const undone = new Set<NativeChatToolCallBlock>()
  const undoneIds = new Set<string>()
  const pairs = pairToolBlocks(blocks)
  for (const pair of pairs) {
    if (pair.call && isUndone(pair)) {
      undone.add(pair.call)
      if (pair.call.callId !== undefined) {
        undoneIds.add(pair.call.callId)
      }
    }
  }
  // A Diff row repeats its call's edit, so it shares that call's end.
  for (const { call } of pairs) {
    const owner = call ? companionDiffCallId(call) : null
    if (call && owner !== null && undoneIds.has(owner)) {
      undone.add(call)
    }
  }
  return undone
}
