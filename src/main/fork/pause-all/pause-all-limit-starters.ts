// Pause all (FORK.md "Pause all"): the starter rows for what upstream starts for an agent a usage limit
// stopped, beside limit resume itself: the automatic account-switch restart (BAD-1670), the chats a
// picked account continues (BAD-2081), a chat a picked model continues (BAD-2316) and a limited group member's queued mail (BAD-2074); and the goals
// an agent's own CLI runs (BAD-2215), kept here for the file length limit. Part of `PAUSE_ALL_STARTERS`.
import type { PauseAllStarter } from './pause-all-starters'

export const PAUSE_ALL_LIMIT_STARTERS: readonly PauseAllStarter[] = [
  {
    id: 'codex-goal',
    starter:
      "A Codex chat's own goal: the CLI opens the goal's next turn by itself, also when its thread is resumed (BAD-2215)",
    answer: 'held',
    reason:
      'Orca pauses the goal when the switch is engaged, or at the first turn that shows one active, and the chat says so; the running turn finishes. Setting or resuming a goal is refused with the reason. Resume-all resumes only the goals held here, once.',
    // The commit hook and the hold; its release reads are counted at muse-goal.
    gates: [
      { file: 'src/main/fork/pause-all/pause-all-goal-hold.ts', calls: 2 },
      {
        file: 'src/main/native-chat/agent-session-wire/operations/structured-agent-session-thread-goal.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/native-chat/agent-session-wire/host/structured-agent-session-publication-wiring.ts',
      call: 'forkPauseAllSeesGoal'
    }
  },
  {
    id: 'muse-goal',
    starter: "A Muse or ZCode chat's own goal, which its CLI works on by itself (BAD-2215)",
    answer: 'held',
    reason:
      "The same hold as codex-goal, through the agent's own goal pause; not checked with a real Muse or ZCode.",
    gates: [{ file: 'src/main/fork/pause-all/pause-all-goal-hold.ts', calls: 2 }],
    orcad: {
      from: 'src/main/native-chat/agent-session-wire/host/structured-agent-session-publication-wiring.ts',
      call: 'installForkPauseAllGoalHold'
    }
  },
  {
    id: 'prompt-suggestions',
    starter:
      "The second agent that guesses the owner's next message after a turn of an open chat, off unless the owner turns it on (upstream v1.4.322, BAD-2102)",
    answer: 'skipped',
    reason: 'No agent is started and no suggestion shows; the turn is not caught up.',
    gates: [
      {
        file: 'src/main/runtime/agent-session/launch/structured-agent-setting-gates.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/runtime/agent-session/installation/runtime-structured-agent-session-bootstrap.ts',
      call: 'structuredAgentSettingGates'
    }
  },
  {
    id: 'account-switch-restart',
    starter:
      "Upstream's automatic account switching: a terminal agent stopped by its own usage limit, restarted on the next account with a continue prompt (BAD-1670), and the plain restart of an Antigravity terminal that switch left behind (upstream v1.4.323, BAD-2108)",
    answer: 'held',
    reason:
      'One hold per pane, shown by orca pause-status; at resume-all it is restarted once when limit resume for terminals is on, else left for the owner. A left-behind Antigravity terminal stays as it is.',
    gates: [{ file: 'src/main/fork/limit-resume/account-switch-restart.ts', calls: 2 }],
    orcad: {
      from: 'src/main/runtime/agent-session/usage-limits/automatic-switch.ts',
      call: 'forkPaneMover'
    }
  },
  {
    id: 'selected-account-continue',
    starter:
      "Upstream's continue of the chats a usage limit stopped once another account is picked: the offer's Continue, or at once with automatic account switching on (BAD-2081)",
    answer: 'held',
    reason:
      "Asked when a pass takes the chat and again just before the message; the pick is kept, so each chat continues once after resume-all. A chat an agent guard paused waits for a person, and one with a draft waits as it does at a reset. The offer's terminals are held by account-switch-restart.",
    gates: [
      {
        file: 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-selected.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/runtime/rpc/methods/accounts/accounts.ts',
      call: 'usageLimitedAgents'
    }
  },
  {
    id: 'picked-model-continue',
    starter:
      "Upstream's early continue of a chat stopped at one model's limit once a person picks another model (upstream v1.4.329, BAD-2316)",
    answer: 'held',
    reason:
      'Asked when a pass takes the chat and again just before the message; the pick is kept on the chat, so it continues once after resume-all. A chat an agent guard paused waits for a person, and one with a draft waits as it does at a reset, counted from the pick.',
    gates: [
      {
        file: 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-sweep.ts',
      call: 'disp.usageLimitContinueReadiness'
    }
  },
  {
    id: 'limited-group-mail',
    starter:
      "Upstream's release of the mail queued in a bot group member's chat 10 minutes past its usage limit reset, whatever kept its continue from coming (BAD-2074), or its move to the bot's newly saved agent (upstream v1.4.326)",
    answer: 'held',
    reason:
      'The mail stays queued and is released once by the first pass after resume-all; a member an agent guard paused waits for a person.',
    gates: [
      {
        file: 'src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-mail-hold.ts',
        calls: 1
      },
      {
        file: 'src/main/native-chat/agent-session-wire/delivery/structured-agent-session-queued-wiring.ts',
        calls: 1
      }
    ],
    orcad: {
      from: 'src/main/native-chat/agent-session-wire/host/structured-agent-session-host.ts',
      call: 'usageLimit.start'
    }
  }
]
