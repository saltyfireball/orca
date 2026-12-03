// Pause all (BAD-1378, FORK.md "Pause all"): the starter rows for the wakes Orca gives an agent by
// mail, and the report paths that only tell a coordinator, with the inert pull request waker moved here to keep
// the main table under the file length limit; and an agent's `orca agent send` (BAD-1390). Part of
// `PAUSE_ALL_STARTERS`.
import type { PauseAllStarter } from './pause-all-starters'

export const PAUSE_ALL_WAKE_STARTERS: readonly PauseAllStarter[] = [
  {
    id: 'agent-send',
    starter:
      "`orca agent send` run by an agent (an agent marker in the CLI's environment, or a terminal that hosts an agent) into an existing chat (BAD-1390)",
    answer: 'refused',
    reason:
      "The agent is told Pause all is on and nothing was sent; a person's own `orca agent send` (the Orca window, a phone, a plain terminal) goes, and a send resumed after a restart replays its operation.",
    gates: [{ file: 'src/main/fork/agent-send-caller/agent-send-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/agent-conversations/agent-conversation-methods.ts',
      call: 'sendToAgentConversation'
    }
  },
  {
    id: 'chat-worker-background-wake',
    starter:
      "A chat worker's wake after its background task ended: the wake and the 30 second fallback for agents whose own wake is best effort (BAD-1378)",
    answer: 'held',
    reason:
      'The wake mail is not written and the chat not notified while paused; the wake is given once at resume-all if the worker is still owed it.',
    gates: [
      {
        file: 'src/main/runtime/orchestration/workers/turn-stops/chat-worker-background-wake.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/runtime/orchestration/workers/turn-stops/worker-background-waits.ts',
      call: 'wakeChatWorkerAfterBackgroundExit'
    }
  },
  {
    id: 'claude-self-wake',
    starter:
      "A Claude chat worker's own turn after its background task ended: the CLI runs the task notification as a prompt by itself, with no Orca wake (BAD-1378)",
    answer: 'held',
    reason:
      "The launch's UserPromptSubmit hook blocks the notification before any model call and the worker's finish is not reported; resume-all gives it one wake through its Dispatch mailbox if it is still owed one.",
    gates: [{ file: 'src/main/fork/pause-all/pause-all-self-wake-hold.ts', calls: 1 }],
    orcad: {
      from: 'src/main/claude/structured/launch/claude-structured-launch-resolution.ts',
      call: 'forkPauseAllClaudeHooks'
    }
  },
  {
    id: 'slept-mail-wake',
    starter: 'Mail waking an Agent-slept terminal agent in place (BAD-1378)',
    answer: 'held',
    reason:
      'The mail stays unread and the agent stays asleep while paused; its wake is asked again once at resume-all. An explicit terminal send or worker start that names the agent is not mail and goes on.',
    gates: [
      {
        file: 'src/main/runtime/orchestration/mailbox/routing/slept-mailbox-wake.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/runtime/orchestration/mailbox/routing/slept-mailbox-runtime.ts',
      call: 'request'
    }
  },
  {
    id: 'worker-reports',
    starter:
      "Worker reports and escalations to the coordinator, including the usage-limit stall report (BAD-1378): mail to the coordinator's chat that tells it, not a turn given to the worker",
    answer: 'allowed',
    reason:
      'A report only reads to the coordinator, and a report into a bot chat waits there with the rest of its mail (bot-mail).',
    gates: []
  },
  {
    id: 'agent-event-notice',
    starter: "An agent event's trip notice to a bot's chat",
    answer: 'allowed',
    reason: "It is bot mail: the chat's own hold (bot-mail) keeps it unread while paused.",
    gates: []
  },
  {
    id: 'pr-waker',
    starter: 'Bot pull request waker',
    answer: 'allowed',
    reason: 'Inert: it accepts pull request events and drops them.',
    gates: []
  }
]
