// BAD-669 (FORK.md "Worker archive"): `orca orchestration worker-cleanup`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { CALLER_REASON_FLAG } from './caller-reason'

export const FORK_WORKER_CLEANUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['orchestration', 'worker-cleanup'],
    summary: 'Remove the workspaces of finished workers that hold no unmerged or uncommitted work',
    usage:
      'orca orchestration worker-cleanup [--bot <name>] [--dry-run] [--include-remote] [--environment <server>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'dry-run', 'include-remote'],
    notes: [
      'Acts on workspaces a worker start created (--worktree new-child or new-top-level) whose worker finished. It never touches a workspace a worker did not create, a bot home or a workspace you own.',
      'A workspace is removed like `orca worktree rm`: terminals stopped, checkout removed, the git branch kept. One that is kept open, pinned, in use, running, has uncommitted or untracked changes, or has commits on no base branch is listed with the reason and left alone.',
      'The automatic archive does the same on a timer once the delay in Settings > Blackfish has passed; this command acts now and waives the delay.',
      '--dry-run lists what would be removed and what is skipped, and removes nothing.',
      '--bot limits it to the workers a bot started (its name or id), on paired servers too when this machine started them there.',
      'Uncommitted or untracked files whose content is already on a base branch (a patch committed elsewhere), and a nested worktree that is clean and landed, do not hold a workspace: it is removed with them, after Orca snapshots them. A branch whose files equal the base branch, that was squash-merged, or whose merged pull request holds its commits counts as merged. Anything else still holds it.',
      '--include-remote also asks every paired server to clean up its own workspaces.',
      '--bot with --environment <server> asks only that server, from this machine, which knows the workers it started there.'
    ],
    examples: [
      'orca orchestration worker-cleanup --dry-run',
      'orca orchestration worker-cleanup --bot aria',
      'orca orchestration worker-cleanup --bot aria --environment lab-server --dry-run',
      'orca orchestration worker-cleanup --include-remote --dry-run --json'
    ]
  },
  {
    path: ['bot', 'chats-cleanup'],
    summary:
      'Close the bot chats that are finished: their card is done, they reported back, or they sat idle too long',
    usage: 'orca bot chats-cleanup [--bot <name>] [--dry-run] [--include-remote] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'dry-run', 'include-remote'],
    notes: [
      "Closes a chat like Close chat in the sidebar: its history stays in the bot's Chats tab. Never a Home Chat, a chat that is running, queued or waiting on you, or one you typed into within the idle window.",
      'A chat closes when its card (a key such as ABC-12 in the title) is Done or Canceled, when a chat Orca started finished and reported back, or when it has been idle longer than forkBotChatAutoCloseIdleHours (24). The automatic pass does the same on a timer; this command runs it now.',
      '--dry-run lists what would close and why, and closes nothing.',
      '--bot limits it to one bot (its name or id).',
      "--include-remote also asks every paired server to close its own bots' chats."
    ],
    examples: [
      'orca bot chats-cleanup --dry-run',
      'orca bot chats-cleanup --bot builder',
      'orca bot chats-cleanup --include-remote --dry-run --json'
    ]
  },
  {
    path: ['agent', 'close'],
    summary: "Close a finished chat's tab, keeping its history",
    usage: 'orca agent close <id> [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      "<id> is the chat's `orca_session_id:` ID from `orca agent list` or Copy Orca Session ID.",
      'Closes the chat the way an ended session closes: its agent stops and its tab closes, and its history is kept, so it reopens from Session History or the automation run that opened it.',
      'A chat that is in a turn or waiting on you is refused and left open. A terminal agent is refused too; close its terminal with `orca terminal close`.',
      '--environment closes a chat on that paired server.'
    ],
    examples: [
      'orca agent close orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595',
      'orca agent close orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --environment lab-server --json'
    ]
  },
  {
    path: ['agent', 'stop'],
    summary: "Stop a chat's running turn, as its Stop button does; the chat stays open",
    usage: 'orca agent stop <id> [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      "<id> is the chat's `orca_session_id:` ID from `orca agent list` or Copy Orca Session ID.",
      "Sends the chat's own Stop button: the turn is interrupted and follow-ups queued behind it are held (resume them in the chat), as after a press of Stop. For a bot in a group room it stops that one bot's session, not the room. The chat stays open; send it more work or close it with `orca agent close`.",
      'A chat with no turn running answers that there is nothing to stop and exits 0. An ID no agent has is an error naming it. A terminal agent is refused; interrupt it in its terminal.',
      'The same callers may stop a chat as may press its Stop: a bot that left a group room cannot stop its session there.',
      '--environment stops a chat on that paired server.'
    ],
    examples: [
      'orca agent stop orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595',
      'orca agent stop orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --environment lab-server --json'
    ]
  },
  // BAD-1508: restart a chat's agent process in place.
  {
    path: ['agent', 'restart'],
    summary: "Restart a chat's agent process, keeping its tab and conversation",
    usage: 'orca agent restart <id> [--reason <text>] [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', CALLER_REASON_FLAG],
    positionalArgs: ['id'],
    notes: [
      "<id> is the chat's `orca_session_id:` ID from `orca agent list` or Copy Orca Session ID.",
      "Stops the chat's agent process and starts a new one that reopens the same conversation, as reopening the chat does. Use it after the agent's program changed: an agent kept running under the terminal daemon outlives an app restart and keeps its old code.",
      'A chat that is in a turn, starting, or waiting on you is refused and its agent is left running. A terminal agent is refused; restart it in its terminal.',
      '--environment restarts a chat on that paired server.',
      "An agent restarting another chat's agent waits for the person's yes in Orca; --reason says why in that question."
    ],
    examples: [
      'orca agent restart orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595',
      "orca agent restart orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --reason 'load the new adapter code'",
      'orca agent restart orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --environment lab-server --json'
    ]
  }
]
