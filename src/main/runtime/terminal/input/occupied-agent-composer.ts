import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { agentComposerHoldsTextAtCursor, composerDraftCursor } from './agent-composer-unsent-text'

const COMPOSER_OCCUPIED = 'agent_prompt_composer_not_empty'

/** Whether the composer provably holds unsent text, a parked paste's chip included. A screen
 *  that isn't whole and current, or shows no known composer, proves nothing. */
export function agentComposerProvablyOccupied(
  state: RuntimeHeadlessTerminal | null,
  ptyOutputSequence: number,
  agent: TerminalAgent | null,
  reportedDraft: boolean | undefined
): boolean {
  if (
    !state ||
    state.unrepaintedReflowGrid !== undefined ||
    state.outputSequence < ptyOutputSequence ||
    state.emulator.isSynchronizedOutput
  ) {
    return false
  }
  // Why: this has no cap, so a misread draft blocks the dispatch for as long as it shows.
  return agentComposerHoldsTextAtCursor(
    composerDraftCursor(state.emulator.getCursorLineContext(), reportedDraft),
    agent
  )
}

export function composerOccupiedRefusal(handle: string): OrchestrationError {
  return new OrchestrationError(
    COMPOSER_OCCUPIED,
    `The agent in terminal ${handle} has unsent text in its input box, so the task was not typed there. Submit or clear that text (a lone ! there is shell mode, which Backspace leaves), or use another terminal, then dispatch again.`
  )
}

/** Fork (BAD-2256): an occupied composer whose text is shell mode's `!`. */
class ShellModeRefusal extends OrchestrationError {}

export function shellModeRefusal(handle: string): OrchestrationError {
  const { code, message } = composerOccupiedRefusal(handle)
  return new ShellModeRefusal(code, message)
}

/** Fork (BAD-2348): text may wait in a box whose screen Orca could not read. */
class UnreadableBoxRefusal extends OrchestrationError {}

export function unreadableComposerRefusal(handle: string): OrchestrationError {
  return new UnreadableBoxRefusal(
    COMPOSER_OCCUPIED,
    `Orca could not read the input box of the agent in terminal ${handle}, which may hold unsent text, so nothing was typed there. Look at that terminal, then send again or use another one.`
  )
}

/** Why an occupied composer refused a direct send; the thrown text speaks of a task. Never quotes the draft. */
export function occupiedComposerSendRefusal(
  error: unknown
): Pick<RuntimeTerminalSend, 'refusedReason' | 'refusedMessage'> {
  if (error instanceof ShellModeRefusal) {
    return {
      refusedReason: 'shell-mode',
      refusedMessage:
        "The agent's input box is in shell mode (it starts with !), where the text would run as a command, so nothing was typed. Press Backspace in that terminal until the ! is gone, then send again."
    }
  }
  if (error instanceof UnreadableBoxRefusal) {
    return { refusedReason: 'unreadable-box', refusedMessage: error.message }
  }
  if (isComposerOccupiedRefusal(error)) {
    return {
      refusedReason: 'unsent-text',
      refusedMessage:
        "The agent's input box holds text that a person typed and has not sent, so nothing was typed. Send again once they have sent or cleared it, or use another terminal."
    }
  }
  return {}
}

/** Thrown before a prompt's first write, so nothing was typed. */
export function isComposerOccupiedRefusal(error: unknown): boolean {
  return error instanceof OrchestrationError && error.code === COMPOSER_OCCUPIED
}
