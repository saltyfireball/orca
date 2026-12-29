// Pause all over Claude's own background-exit turn (BAD-1378, FORK.md "Pause all"). A Claude chat
// whose background task ends starts its next turn by itself: the CLI queues a task notification
// and runs it as a prompt, with nothing written to its input and no Orca wake involved. Every
// structured Claude launch carries an SDK UserPromptSubmit hook from here; for a task-notification
// prompt it asks the installed holder, which holds the turn of a chat worker while the switch is
// engaged. A held prompt is blocked (Claude makes no model call and the notification is dropped),
// and the holder gives the worker one wake turn at resume-all. BAD-2158: a /loop wakeup or a scheduled
// prompt, which Claude also starts by itself, is held for any chat (pause-all-wakeup-hold.ts). Every
// other prompt goes on.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import { asForkClaudeWakeupKind, forkClaudeStartingWakeup } from './pause-all-claude-wakeup-frames'
import { isForkPauseAllEngaged } from './pause-all-state'
import { holdForkClaudeWakeup } from './pause-all-wakeup-hold'

/** Holds `sessionId`'s self-wake for `notification`: true when it is held, false to let it run. */
export type ForkClaudeSelfWakeHolder = (sessionId: string, notification: string) => boolean

const HELD_REASON =
  'Orca Pause all is on: this background task notification waits, and Orca gives the agent one turn about it at resume-all.'
const HELD_WAKEUP_REASON =
  'Orca Pause all is on: this wakeup did not run, and Orca gives the chat one turn that names it at resume-all.'

let holder: ForkClaudeSelfWakeHolder | null = null

/** Installed by the runtime that owns chat workers (WorkerBackgroundWaits), here and on orcad. */
export function setForkClaudeSelfWakeHolder(next: ForkClaudeSelfWakeHolder | null): void {
  holder = next
}

/** A prompt Claude made from its own task notification, not one a person or Orca sent. */
export function isClaudeTaskNotificationPrompt(prompt: unknown): prompt is string {
  return typeof prompt === 'string' && prompt.trimStart().startsWith('<task-notification>')
}

function selfWakeHook(sessionId: string): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'UserPromptSubmit' || typeof input.prompt !== 'string') {
      return {}
    }
    const { prompt, source } = input
    try {
      if (isClaudeTaskNotificationPrompt(prompt)) {
        return holder?.(sessionId, prompt) ? { decision: 'block', reason: HELD_REASON } : {}
      }
      if (!isForkPauseAllEngaged()) {
        return {}
      }
      // Older Claude leaves `source` out of the hook and names the wakeup on its stream instead.
      const kind =
        source === undefined
          ? await forkClaudeStartingWakeup(sessionId)
          : asForkClaudeWakeupKind(source)
      return kind && holdForkClaudeWakeup(sessionId, kind, prompt)
        ? { decision: 'block', reason: HELD_WAKEUP_REASON }
        : {}
    } catch (error) {
      // A hold that cannot be read lets the turn run, as it did before the hold existed.
      console.warn('[fork-pause-all] holding a Claude self-wake failed', error)
      return {}
    }
  }
}

/** `options` with the self-wake hook appended after any hooks they already carry, so a kept
 *  agent's callback ids (in option order) keep naming the same callbacks. */
export function forkPauseAllClaudeHooks<T extends Pick<ClaudeAgentSdkOptions, 'hooks'>>(
  sessionId: string,
  options: T
): T {
  const hooks = options.hooks ?? {}
  return {
    ...options,
    hooks: {
      ...hooks,
      UserPromptSubmit: [...(hooks.UserPromptSubmit ?? []), { hooks: [selfWakeHook(sessionId)] }]
    }
  }
}
