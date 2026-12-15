// Fork (BAD-1826, FORK.md "An automation can steer into its chat's running turn"): the store keeps
// `forkBusyChat` only as `steer`, and only on an automation whose runs reuse a chat.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  FORK_AUTOMATION_BUSY_CHAT_PARAM,
  isForkAutomationBusyChat,
  type ForkAutomationBusyChat
} from '../../../shared/fork/automation-busy-chat'

const createScope = new AsyncLocalStorage<ForkAutomationBusyChat>()

/** Dispatcher hook on `automation.create`: the store's write reads the call's choice. */
export function withForkAutomationBusyChatCreate<T>(
  call: { request: { params?: unknown } },
  run: () => T
): T {
  const params = call.request.params
  const asked =
    typeof params === 'object' && params !== null && FORK_AUTOMATION_BUSY_CHAT_PARAM in params
      ? params[FORK_AUTOMATION_BUSY_CHAT_PARAM]
      : undefined
  return isForkAutomationBusyChat(asked) ? createScope.run(asked, run) : run()
}

/** Spread into a new automation: the choice its create call sent, if any. */
export function forkAutomationCreateBusyChat(): { forkBusyChat?: ForkAutomationBusyChat } {
  const asked = createScope.getStore()
  return asked ? { forkBusyChat: asked } : {}
}

function whyNoReusedChat(automation: Automation): string | null {
  if (automation.bot) {
    return "a bot's automation runs through its bot's own chats"
  }
  if (automation.surface !== 'chat') {
    return 'it runs in a terminal (a chat run is chosen in the automation dialog)'
  }
  if (automation.workspaceMode !== 'existing' || !automation.reuseSession) {
    return 'each run starts a fresh chat (it needs an existing workspace and --reuse-session)'
  }
  return null
}

/** Settles the choice on a record about to be stored. `asked` is what this write sent: a `steer`
 *  that cannot apply is refused; one kept from before is dropped when an edit made it inapplicable
 *  (a move to a new workspace per run turns session reuse off the same way). */
export function forkSettleAutomationBusyChat(
  automation: Automation,
  asked: ForkAutomationBusyChat | undefined
): void {
  if (automation.forkBusyChat !== 'steer') {
    delete automation.forkBusyChat
    return
  }
  const why = whyNoReusedChat(automation)
  if (!why) {
    return
  }
  if (asked === 'steer') {
    throw new Error(
      `--busy-chat steer needs a project chat automation that reuses its chat; this one cannot: ${why}.`
    )
  }
  delete automation.forkBusyChat
}
