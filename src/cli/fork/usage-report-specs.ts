// SLRM-2104 (FORK.md "Usage and cost report"): `orca usage-report`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FORK_USAGE_REPORT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['usage-report'],
    summary:
      'Show tokens and estimated cost of the Claude, Codex and GitHub Copilot agents Orca counts',
    usage: 'orca usage-report [--by chat|coordinator|workspace|day|card] [--days <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'by', 'days'],
    notes: [
      'Rolled up per chat (the default), per coordinator (a chat plus the workers it dispatched), per workspace, per day, or per card. A chat includes its sub-agents.',
      'Cards come from the card pattern in Settings > Blackfish > Usage report, a regular expression over the workspace name; group 1 (or the whole match) is the card. Empty by default.',
      'Costs are estimates from the price table in the same settings. Chats signed in with a subscription show tokens only: they are not billed per token. GitHub Copilot costs are its reported tokens at list prices, not its bill.',
      '--days N keeps the last N days, today included. Without it, everything the ledger keeps.'
    ],
    examples: [
      'orca usage-report',
      'orca usage-report --by day --days 7',
      'orca usage-report --by coordinator --json'
    ]
  },
  // BAD-1367 (FORK.md "Token usage per bot, chat and worker"): `orca usage tokens`.
  {
    path: ['usage', 'tokens'],
    summary:
      'Claude Code tokens per bot, model, chat and worker, on this machine and its paired servers',
    usage:
      'orca usage tokens [--since 24h|7d|<n>h|<n>d[,...]] [--bot <name>] [--top <n>] [--local] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'since', 'bot', 'top', 'local'],
    notes: [
      'Read from the Claude Code session logs on each machine: input, cache read, cache write and output tokens and the model of every assistant message, each message id once. Counts only, never message text.',
      'Without --since: the last 24 hours and the last 7 days. Per host, per bot (with each model), per model, and the largest chats and workers.',
      'A worker counts under the bot whose chat started it (on a paired server too) and the bot item that links its Dispatch. A session Orca did not start counts under the bot whose home it ran in, else under no bot. The bots add up to the hosts.',
      'The first run reads every log of the window and can take a minute; a machine still reading says so, one whose reader failed gives the reason, and the next run reads only what changed.',
      '--local leaves out paired servers. --json gives the same numbers for an agent.'
    ],
    examples: [
      'orca usage tokens',
      'orca usage tokens --since 24h --bot scout',
      'orca usage tokens --since 7d --top 20 --json'
    ]
  }
]
