// Pause all (BAD-1378, FORK.md "Pause all"): the starter rows for the wakes Orca gives an agent by
// mail, and the report paths that only tell a coordinator, with the inert pull request waker moved here to keep
// the main table under the file length limit; and an agent's `orca agent send` (BAD-1390), `orca chat
// continue` and `orca limits resume-now` (BAD-1439), upstream's idle compaction (BAD-1546), and
// upstream's worker auto-continue and the reviewer gate's rerun at start (BAD-1687), and `orca bot post --to owner` (BAD-1971), and the
// connector writes as a bot (BAD-2051, BAD-2075), and upstream's recovery of terminal agents a host
// reboot cut (BAD-2080). Part of `PAUSE_ALL_STARTERS`.
import { PAUSE_ALL_LIMIT_STARTERS } from './pause-all-limit-starters'
import type { PauseAllStarter } from './pause-all-starters'

export const PAUSE_ALL_WAKE_STARTERS: readonly PauseAllStarter[] = [
  ...PAUSE_ALL_LIMIT_STARTERS,
  {
    id: 'cut-message-resend',
    starter: "A person's message Claude had not saved when Orca stopped, sent again (BAD-2311)",
    answer: 'held',
    reason: 'The message stays in the chat as sent; resume-all looks again and sends it once.',
    gates: [{ file: 'src/main/fork/cut-message/recover-cut-messages.ts', calls: 1 }],
    orcad: {
      from: 'src/main/native-chat/agent-session-wire/delivery/structured-agent-session-host-delivery.ts',
      call: 'forkRecoverCutMessages'
    }
  },
  {
    id: 'agent-send',
    starter:
      "`orca agent send` run by an agent (an agent marker in the CLI's environment, or a terminal that hosts an agent) into an existing chat (BAD-1390)",
    answer: 'refused',
    reason:
      "The agent is told Pause all is on and nothing was sent; a person's own `orca agent send` (the Orca window, a phone, a plain terminal) goes, and a send resumed after a restart replays its operation. An agent's send into the own chat of one paused bot is refused too, naming the bot's pause (BAD-1439).",
    gates: [{ file: 'src/main/fork/agent-send-caller/agent-send-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/agent-conversations/agent-conversation-methods.ts',
      call: 'sendToAgentConversation'
    }
  },
  {
    id: 'bot-post-owner',
    starter:
      "`orca bot post --to owner` (connector.postOwner) from an agent or a paired computer: a post into the owner's Telegram, Feishu or Lark or iMessage DM (BAD-1971)",
    answer: 'refused',
    reason:
      "Nothing is posted and the caller is told Pause all is on; the person's window and phone go. An automation's --results-to owner is not this method: Pause all skips the automation's run.",
    gates: [{ file: 'src/main/fork/post-owner-caller/post-owner-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/connectors/connector.ts',
      call: 'forkPostOwnerCaller'
    }
  },
  {
    id: 'bot-chat-act',
    starter:
      '`orca slack`, `orca telegram` and `orca lark` writes, and `orca bot reply` with a file, card, buttons or a reaction (connector.act, delivered here or by the cloud), from an agent or a paired computer (BAD-2051, BAD-2075)',
    answer: 'refused',
    reason:
      "Nothing is sent and the caller is told Pause all is on; reads (find, read) still go, and so do the person's window and phone.",
    gates: [{ file: 'src/main/fork/connector-act-caller/connector-act-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/connectors/connector-act.ts',
      call: 'forkConnectorActCaller'
    }
  },
  {
    id: 'agent-chat-continue',
    starter:
      '`orca chat continue` run by an agent: the Continue of a chat its usage limit stopped (BAD-1439)',
    answer: 'refused',
    reason:
      "The agent is told Pause all is on and nothing was moved or sent; a person's own `orca chat continue` goes, as the chat's Continue button does.",
    gates: [{ file: 'src/main/fork/limit-stop/chat-continue.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/fork/fork-chat-continue.ts',
      call: 'forkChatContinue'
    }
  },
  {
    id: 'agent-limits-resume-now',
    starter: '`orca limits resume-now` run by an agent, for a parked chat or terminal (BAD-1439)',
    answer: 'refused',
    reason:
      "The agent is told Pause all is on and nothing was sent; a person's resume-now of a parked terminal goes (a parked chat waits for everyone while paused).",
    gates: [{ file: 'src/main/fork/limit-resume/limit-resume-service.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/fork/fork-limit-resume.ts',
      call: 'forkLimitResumeNow'
    }
  },
  {
    id: 'agent-manual-run',
    starter:
      "An automation's Run now asked by an agent: `orca automations run` from an agent's CLI here or over a pairing, or the owner's deputy here or relayed (BAD-1543)",
    answer: 'skipped',
    reason:
      "Recorded as a skipped run in run history, naming Pause all (or the automation's spend cap) and who asked; a person's Run now (the Orca window, a paired window, the phone) starts as before.",
    gates: [{ file: 'src/main/fork/automation-run-caller/manual-run-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/fork/automation-run-caller/dispatch-request-hooks.ts',
      call: 'forkAgentManualRunRefusal'
    }
  },
  {
    id: 'webhook-delivery',
    starter:
      "A delivery to the fork's webhook listener (`orca webhooks add`), which starts its automation as a manual run (BAD-1592)",
    answer: 'skipped',
    reason:
      "Recorded as a skipped run in run history, naming Pause all (or the automation's spend cap) and the hook; the sender is answered skipped with why, and its payload is dropped, so nothing is caught up after resume-all (BAD-1627).",
    gates: [{ file: 'src/main/fork/webhooks/webhook-run-hold.ts', calls: 2 }],
    orcad: {
      from: 'src/main/fork/automation-run-caller/dispatch-request-hooks.ts',
      call: 'forkWebhookRunRefusal'
    }
  },
  {
    id: 'agent-restart',
    starter:
      "`orca agent restart` run by an agent: a chat's agent process stopped and started again, or started in a chat with none (BAD-1541)",
    answer: 'refused',
    reason:
      "The agent is told Pause all is on and nothing was stopped or started; the chat menu's Restart agent and a person's own `orca agent restart` go. Outside Pause all an agent restarts only its own chat's agent; another chat's waits for a person (BAD-1541).",
    gates: [{ file: 'src/main/fork/agent-restart/agent-restart-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/fork/fork-agent-restart.ts',
      call: 'forkAgentRestartAdmit'
    }
  },
  {
    id: 'agent-inbox-answer',
    starter:
      '`orca inbox answer` run by an agent: an answer to a Decision inbox row, sent into that chat or terminal (BAD-1484)',
    answer: 'refused',
    reason:
      "The agent is told Pause all is on and nothing was sent; a person's answer (the Decision inbox, a phone, a plain terminal) goes, as before.",
    gates: [{ file: 'src/main/fork/idle-recovery/idle-recovery-answer-caller.ts', calls: 1 }],
    orcad: {
      from: 'src/main/runtime/rpc/methods/fork/fork-idle-recovery.ts',
      call: 'forkInboxAnswer'
    }
  },
  {
    id: 'idle-compaction',
    starter:
      "Upstream's idle compaction: a compact sent to a long idle Claude chat before its prompt cache expires, starting its agent when none runs (BAD-1546)",
    answer: 'skipped',
    reason:
      'Logged for the chat and not caught up; the next idle period after resume-all compacts as upstream does, and the turn after the pause starts cache-cold.',
    gates: [
      {
        file: 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-idle-compaction.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/native-chat/agent-session-wire/host/structured-agent-session-host.ts',
      call: 'startIdleCompaction'
    }
  },
  {
    id: 'reboot-recovery',
    starter:
      "Upstream's recovery after a host reboot: a terminal agent with no Dispatch whose turn the reboot cut, started again in its pane and sent the restart continue prompt (BAD-2080)",
    answer: 'held',
    reason:
      'Asked before the start and again before the prompt; the pane is noted on disk, shown by orca pause-status and recovered once at resume-all, also after a restart. A pane an agent guard paused waits for a person to resume it.',
    gates: [{ file: 'src/main/runtime/terminal/recovery/rebooted-terminal-turns.ts', calls: 2 }],
    orcad: {
      from: 'src/main/backend/core-runtime-activation.ts',
      call: 'recoverRestoredTerminals'
    }
  },
  {
    id: 'worker-auto-continue',
    starter:
      "Upstream's worker auto-continue: the one continue turn (trusted-local:worker-auto-continue) an Antigravity worker gets when its turn fails with the NOT_FOUND warning (BAD-1687)",
    answer: 'held',
    reason:
      "One hold per Dispatch, shown on the worker's row; at resume-all the failure is handled once more and the continue goes if the Dispatch is still open and its continue unspent.",
    gates: [
      {
        file: 'src/main/runtime/orchestration/workers/turn-stops/chat-worker-not-found-continue.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/runtime/orchestration/workers/turn-stops/chat-worker-runtime-events.ts',
      call: 'escalateChatWorkerError'
    }
  },
  {
    id: 'reviewer-gate-resume',
    starter:
      "The reviewer gate's rerun at start of a review Orca closed during (BAD-1530): a new reviewer on the same head (BAD-1687)",
    answer: 'held',
    reason:
      'No reviewer starts while paused; the Task keeps waiting and its review is resumed once at resume-all (a restart while paused reads it again).',
    gates: [{ file: 'src/main/fork/reviewer-gate/reviewer-resume.ts', calls: 1 }],
    orcad: { from: 'src/main/fork/orchestration-db-installs.ts', call: 'installForkReviewResume' }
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
      from: 'src/main/fork/claude-launch/claude-launch-resolution-hooks.ts',
      call: 'forkPauseAllClaudeHooks'
    }
  },
  {
    id: 'claude-wakeup',
    starter:
      "A Claude chat's own wakeups, worker or not: a /loop wakeup (ScheduleWakeup) and a scheduled prompt (CronCreate), which the CLI runs as prompts by itself (BAD-2158)",
    answer: 'held',
    reason:
      "The launch's UserPromptSubmit hook blocks the wakeup before any model call and the idle stop leaves the chat awake; resume-all gives the chat one turn that names each wakeup it missed. A person's message goes.",
    gates: [
      { file: 'src/main/fork/pause-all/pause-all-claude-self-wake.ts', calls: 1 },
      { file: 'src/main/fork/pause-all/pause-all-wakeup-hold.ts', calls: 2 }
    ],
    orcad: {
      from: 'src/main/fork/claude-launch/claude-launch-resolution-hooks.ts',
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
      from: 'src/main/runtime/orchestration/mailbox/agent-mail-controls.ts',
      call: 'requestSleptMailboxWake'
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
    id: 'restored-pane-open',
    starter:
      'A restored terminal pane started because someone opened, restarted, woke or wrote to it (a tab open, a phone, Restart, a workspace wake, a terminal send that names it), or opened while its project was offline and started once it is back',
    answer: 'allowed',
    reason:
      'It brings the agent back at rest in its own conversation and gives it no turn; the recovery that adds a prompt is reboot-recovery.',
    gates: []
  },
  {
    id: 'orchestration-mail',
    starter:
      'Point-to-point orchestration mail (`orca orchestration send`): the message and the wake it asks for, staged since upstream v1.4.290',
    answer: 'allowed',
    reason:
      "Its wake is notifyMessageArrived, where the held rows keep their own mail: a bot's chat (bot-mail), an Agent-slept terminal agent (slept-mail-wake) and an idle chat worker (chat-worker-background-wake).",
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
  },
  {
    id: 'remote-worker-import',
    starter: "A paired server's worker mail and state imported into this Orca (upstream v1.4.302)",
    answer: 'allowed',
    reason:
      "Its notify is the worker list's crew change, which wakes no agent; the imported mail reaches the coordinator through the peer mail relay, as before.",
    gates: []
  },
  {
    id: 'automation-run-owner-notice',
    starter:
      "An automation run's notice to the chat that started it, or its bot's Home Chat, that the run waits on a prompt, went quiet or is blocked (upstream v1.4.309)",
    answer: 'allowed',
    reason:
      "Its wake is notifyMessageArrived, as orchestration mail's, where the held rows keep their own mail: a bot's chat (bot-mail), an Agent-slept terminal agent (slept-mail-wake) and an idle chat worker (chat-worker-background-wake).",
    gates: []
  }
]
