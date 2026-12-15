// Fork (BAD-1826, FORK.md "An automation can steer into its chat's running turn"): what a run that
// reuses a chat does when that chat is still busy, and how its prompt was delivered.

/** `wait` (the default, also when absent) queues the run behind the chat's running turn; `steer`
 *  hands it to the running turn, as `orca agent send --now` does. */
export const FORK_AUTOMATION_BUSY_CHAT_CHOICES = ['wait', 'steer'] as const
export type ForkAutomationBusyChat = (typeof FORK_AUTOMATION_BUSY_CHAT_CHOICES)[number]

/** How a reused chat took the run's prompt: it started a turn (the chat was idle), it was queued
 *  behind the running turn, it was steered into it, or it asked to steer and was queued because
 *  the chat's agent cannot take a message mid-turn. */
export type ForkAutomationChatDelivery = 'started' | 'queued' | 'steered' | 'queued-cannot-steer'

/** `automation.create` and `automation.update` carry the choice under this param. */
export const FORK_AUTOMATION_BUSY_CHAT_PARAM = 'forkBusyChat' as const
export const FORK_AUTOMATION_BUSY_CHAT_FLAG = 'busy-chat' as const

/** A host that keeps the choice advertises this; an older one drops it and every run waits. */
export const AUTOMATION_FORK_BUSY_CHAT_RUNTIME_CAPABILITY = 'automations.fork-busy-chat.v1' as const

export function isForkAutomationBusyChat(value: unknown): value is ForkAutomationBusyChat {
  return FORK_AUTOMATION_BUSY_CHAT_CHOICES.some((choice) => choice === value)
}

/** The run line for `orca automations runs`. */
export function forkAutomationChatDeliveryLine(delivery: ForkAutomationChatDelivery): string {
  switch (delivery) {
    case 'started':
      return 'delivery: started a turn (the chat was idle)'
    case 'queued':
      return 'delivery: queued behind the running turn'
    case 'steered':
      return 'delivery: steered into the running turn'
    case 'queued-cannot-steer':
      return "delivery: queued behind the running turn (this chat's agent cannot be steered)"
  }
}

/** The show line; only an automation set to steer has one. */
export function forkAutomationBusyChatLines(automation: {
  forkBusyChat?: ForkAutomationBusyChat
}): string[] {
  return automation.forkBusyChat === 'steer'
    ? ['busy chat: steer (a run into its busy chat joins the running turn)']
    : []
}
