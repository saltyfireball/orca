// Agent guards (FORK.md, SLRM-2385): `orca guards`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { CALLER_REASON_FLAG } from './caller-reason'

const HOST_NOTE =
  'Each host guards its own chats and terminal agents; add --environment to ask a paired server.'
const ID_NOTE =
  'An id is as `orca guards list` prints it (a chat session id or a terminal pane key); a unique prefix of 4+ characters is enough.'

export const FORK_GUARDS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['guards', 'list'],
    summary:
      'List agents a guard warned or paused, agents with a spend cap, and Run and automation caps',
    usage: 'orca guards list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The failure-loop guard warns an agent that repeats the same failing tool call, then pauses it if the call fails again.',
      'The spend cap pauses a chat at the end of the turn that took its estimated spend past its cap, and stops a terminal agent (Claude Code or Codex) when its next tool call finishes past it.',
      'Each capped agent lists every cap that covers it with its spend: its own (chat), its Run (a coordinator and its workers together) and its automation (run, day, week). Runs and automations with a cap are listed below the table.',
      HOST_NOTE
    ],
    examples: ['orca guards list', 'orca guards list --json']
  },
  {
    path: ['guards', 'resume'],
    summary: 'Lift a guard pause; a chat spends against its cap again from now',
    usage: 'orca guards resume <id> [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'id'],
    positionalArgs: ['id'],
    notes: [
      ID_NOTE,
      'Messages the interrupt held follow the Stop button: they go after your next message.',
      HOST_NOTE
    ],
    examples: ['orca guards resume 3f2a9c']
  },
  {
    path: ['guards', 'cap'],
    summary:
      'Set one chat its own spend cap in USD, or with --run its whole Run (0 goes back to the default)',
    usage: 'orca guards cap <id> <usd> [--run] [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'id', 'usd', 'run'],
    booleanFlags: ['run'],
    positionalArgs: ['id', 'usd'],
    notes: [
      'Per dispatch: a coordinator caps a worker with the session id worker-start printed.',
      "With --run the cap covers the chat's Run: its coordinator and every worker it dispatched, added together. At the cap every agent in the Run is paused (one in a turn at the end of it).",
      'Spend is estimated from the usage ledger at per-token prices (Settings > Blackfish > Usage report), counted from when the cap is set. Claude and Codex chats and terminals (including terminal workers of a Run) and GitHub Copilot chats are counted; a Copilot chat is priced by the tokens Copilot reports, not by its bill. Not counted: OpenCode, Pi and other agents that report no usage, Copilot terminals, models with no price (the auto model of Copilot among them), terminals on SSH or WSL hosts, and agents on paired servers; a Run lists how many of its agents are not counted, and a cap on such an agent says it cannot stop it.',
      HOST_NOTE
    ],
    examples: [
      'orca guards cap 3f2a9c 5',
      'orca guards cap 3f2a9c 20 --run',
      'orca guards cap 3f2a9c 0'
    ]
  },
  {
    path: ['guards', 'automation-cap'],
    summary:
      'Set an automation its own spend caps in USD per run, per day and per 7 days, a time limit per run, and how many runs group messages may start in an hour',
    usage:
      'orca guards automation-cap <automation id> [--per-run <usd|default>] [--day <usd|default>] [--week <usd|default>] [--time <minutes>] [--messages-per-hour <number|default>] [--reason <text>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      CALLER_REASON_FLAG,
      'id',
      'per-run',
      'day',
      'week',
      'time',
      'messages-per-hour'
    ],
    positionalArgs: ['id'],
    notes: [
      "A run past --per-run is stopped inside its turn, as soon as its counted spend passes the cap, and run history names the cap. It is left to its turn's end when a person wrote in the run's turn, and when it is a chat's own saved wait.",
      '--time stops a run that has worked for that many minutes (1 to 1440, 0 is none), for agents whose spend is not counted. It is off until set, and looked at every 15 seconds to 2 minutes.',
      '--messages-per-hour is how many runs its rules on new group messages (Slack, Telegram, Feishu / Lark) may start in an hour: 10 unless set, 0 for no limit. Further messages are listed as skipped, with one Decision inbox row. A rule that names its senders (from=) is not limited.',
      'Past --day (the local day) or --week (the last 7 days) further scheduled and event runs are skipped, with the reason in run history, and a run in progress is paused; Run now still goes.',
      'A number sets that cap (0 means none for this automation); default follows the Blackfish setting again. A flag you leave out is unchanged.',
      "Spend is what the usage ledger holds for the run's agent, else the cost the run recorded when it finished.",
      'An id is as `orca automations list` prints it; a unique prefix of 4+ characters is enough.',
      HOST_NOTE
    ],
    examples: [
      'orca guards automation-cap 7c1d --day 10',
      'orca guards automation-cap 7c1d --per-run 2 --week default',
      'orca guards automation-cap 7c1d --time 45',
      'orca guards automation-cap 7c1d --messages-per-hour 30'
    ]
  },
  {
    path: ['guards', 'wake-limit'],
    summary:
      'Set how many times in a row webhooks, mail between agents and saved waits may start a chat with no message from a person',
    usage:
      'orca guards wake-limit <chat id|automation id|bot|default> <number|default> [--reason <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, CALLER_REASON_FLAG, 'target', 'limit'],
    positionalArgs: ['target', 'limit'],
    notes: [
      'A chat takes 20 such wakes in a row unless set. Further ones are kept, not dropped, with one Decision inbox row; a message from a person in the chat, or Continue on the row, lets them go and starts the count again.',
      "Never counted: schedules, worker reports, item mail and a person's messages. Mail from a terminal agent is not counted either.",
      'Bot chats and coordinators with live workers have no limit until you give the bot or the chat a number. 0 is no limit; for an automation it leaves its webhooks out. The number of a chat goes before its automation, and that before its bot.',
      'default as the target sets every chat with no number of its own; default as the number removes one.',
      'An id is a chat session id or an automation id; a unique prefix of 4+ characters is enough. A bot also goes by name.',
      HOST_NOTE
    ],
    examples: [
      'orca guards wake-limit 3f2a9c 60',
      'orca guards wake-limit 7c1d 0',
      'orca guards wake-limit default 40'
    ]
  }
]
