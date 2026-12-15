// Fork (BAD-1826, FORK.md "An automation can steer into its chat's running turn"):
// `orca automations create|edit --busy-chat wait|steer`.
import type { CommandSpec } from '../discovery/command-spec'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  AUTOMATION_FORK_BUSY_CHAT_RUNTIME_CAPABILITY,
  FORK_AUTOMATION_BUSY_CHAT_FLAG as FLAG,
  FORK_AUTOMATION_BUSY_CHAT_PARAM as PARAM,
  isForkAutomationBusyChat,
  type ForkAutomationBusyChat
} from '../../shared/fork/automation-busy-chat'

const PATHS = ['automations create', 'automations edit']
const NOTE = `--${FLAG} wait|steer says what a run does when the chat it reuses (a chat automation with --reuse-session) is still busy: wait (the default) queues it behind the running turn; steer hands it to the running turn, as \`orca agent send --now\` does, or starts a turn when the chat is idle. An agent that cannot take a message mid-turn gets it queued. \`orca automations runs\` says which happened. Bot automations and terminal runs refuse steer.`

export function getForkBusyChatFlag(flags: Map<string, string | boolean>): {
  [PARAM]?: ForkAutomationBusyChat
} {
  if (!flags.has(FLAG)) {
    return {}
  }
  const value = flags.get(FLAG)
  if (!isForkAutomationBusyChat(value)) {
    throw new RuntimeClientError('invalid_argument', `--${FLAG} takes wait or steer.`)
  }
  return { [PARAM]: value }
}

/** A bot's automation runs through its bot's own chats, which this choice does not cover. */
export function refuseForkBusyChatOnBot(flags: Map<string, string | boolean>): void {
  if (flags.has(FLAG)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${FLAG} applies to a project chat automation that reuses its chat, not to a bot's automation.`
    )
  }
}

/** An older host drops the choice, so every run would wait: refuse before writing. */
export async function assertForkBusyChatSupported(
  client: RuntimeClient,
  param: { [PARAM]?: ForkAutomationBusyChat }
): Promise<void> {
  if (param[PARAM] !== 'steer') {
    return
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!(status.result.capabilities ?? []).includes(AUTOMATION_FORK_BUSY_CHAT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This host's Orca cannot keep --${FLAG} steer, so its runs would wait. Update Orca on that host. Nothing was saved.`
    )
  }
}

export function withForkBusyChatFlag(specs: CommandSpec[]): CommandSpec[] {
  return specs.map((spec) =>
    PATHS.includes(spec.path.join(' '))
      ? {
          ...spec,
          usage: spec.usage.replace(/ \[--json\]$/, ` [--${FLAG} wait|steer] [--json]`),
          allowedFlags: [...spec.allowedFlags, FLAG],
          notes: [...(spec.notes ?? []), NOTE]
        }
      : spec
  )
}
