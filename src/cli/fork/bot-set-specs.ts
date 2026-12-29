// BAD-635 (FORK.md "Bot model from the CLI"): `orca bot set`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { CALLER_REASON_FLAG } from './caller-reason'
import { BOT_PROFILE_FLAGS } from './bot-set-profile'

export const FORK_BOT_SET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'set'],
    summary:
      "Set the model and effort a bot's new chats start on, for one bot or all of them, or how it works; rename, pause, resume, color, set the purpose or turn the nightly Tidy-up on or off for one",
    usage:
      'orca bot set (--bot <name> [--agent <agent>] [--name <new>] [--pause [--yes] | --resume] [--purpose <text> | --purpose-file <path>] [--color <color>] [--tidy-up on|off|night|week] [--approvers owner|everyone] | --all [--agent <agent>]) [--model <id>] [--effort <level>] [--clear] [--reason <text>] [--json]\n  orca bot set [--bot <name>] [--code-work self|workers|default] [--questions chat|needs-you|default] [--json]\n  orca bot set --all-bots [--code-work self|workers] [--questions chat|needs-you] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      CALLER_REASON_FLAG,
      'bot',
      'all',
      'agent',
      'model',
      'effort',
      'clear',
      'tidy-up',
      'code-work',
      'questions',
      'all-bots',
      ...BOT_PROFILE_FLAGS
    ],
    booleanFlags: ['clear', 'pause', 'resume', 'all-bots'],
    notes: [
      "The same choice as the model and effort in a bot's settings: saved on the bot (bots.update), used by every new chat it starts. Its open chats that use its defaults switch on their next turn.",
      '--bot takes a name (any case) or id; --all sets every bot on the host, and --agent limits it to bots of one agent. A model belongs to its agent, so --all --model needs every chosen bot on one agent.',
      '--effort alone keeps the bot model; a new --model keeps its effort. --clear removes the choice, so its chats start on the native chat defaults (the last model picked in any chat).',
      'With --environment it sets the bots of that paired server. New bots start on the "bot" row of Settings > Blackfish > Launch defaults when it is set.',
      'BAD-873: with --bot, --agent moves the bot to that agent (its new chats start there, and its Home chat is replaced). It takes a bot agent id or the name of a custom ACP agent from `orca agent custom list`; a custom agent picks its own model, so it takes no --model or --effort.',
      'BAD-1096, with --bot only: --name renames the bot (it keeps its id, home folder and chats; a name another bot has, in any case, is refused). --pause stops it taking conversations and drops its unread requests (each sender is told); it prints how many, and needs --yes when there are any, since they are lost. --resume lets it take them again and delivers mail held while paused.',
      'BAD-1159, with --bot only: --color sets the color of its row in the Bots sidebar (a left edge, a faint wash and a ring on its picture), saved on the bot so every computer and phone shows it. It takes red, orange, yellow, green, teal, blue, purple, pink, a hex color like #14b8a6, or none to clear it. A group room takes the same with `orca bot room color`.',
      "--purpose <text> or --purpose-file <path> (relative to the current folder) replaces what the bot is for: the first paragraph of its SOUL.md, the line bot lists show. The rest of SOUL.md is kept as it is; the text becomes one line of at most 1000 characters. The bot's next turn is told SOUL.md changed.",
      "BAD-1868, with --bot only: --approvers sets who may approve the bot's tool requests from Telegram and Feishu or Lark: owner (the default) or everyone on its Who can ask list. Questions and Stop stay open to everyone who can ask. everyone from an agent's shell waits for a person in the app. `orca bot show` reads it back.",
      "BAD-1318, with --bot only: --tidy-up sets the bot's Tidy-up (Memory upkeep in its settings), the overnight run that tidies its MEMORY.md. off turns it off; on turns it back on at the same pace; night and week turn it on, each night or once a week. Turning it on when it was off counts from then, so nights it was off for are not caught up. Saved on the bot like the settings switch, so the next night's run follows it. `orca bot show --bot <name>` reads it back.",
      '--code-work is "Use worker agents" in Orca: who does repo code work, the bot itself (self) or worker agents (workers). --questions is "Track tasks and questions": where it asks its owner, only in the chat (chat) or on items in Needs you too (needs-you). default follows --all-bots again. Without --bot, a bot changes itself. --all-bots sets every bot without its own answer and is the owner\'s. Set these two apart from every other flag.'
    ],
    examples: [
      'orca bot set --bot Beacon --code-work workers',
      'orca bot set --bot Dispatcher --model haiku',
      'orca bot set --bot Lantern --agent pebble',
      'orca bot set --bot Lantern --name Beacon --purpose "Answers questions about the release notes."',
      'orca bot set --bot Beacon --pause --yes',
      'orca bot set --bot Beacon --color teal',
      'orca bot set --bot Beacon --tidy-up off',
      'orca bot set --bot Beacon --approvers owner',
      'orca bot set --all --model claude-opus-5-5 --effort medium',
      'orca bot set --all --clear --environment work-server'
    ]
  },
  {
    path: ['bot', 'show'],
    summary: "Show one bot's agent, model, pause and Tidy-up setting",
    usage: 'orca bot show --bot <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      '--bot takes a name (any case) or id. With --environment it reads a bot of that paired server.',
      'BAD-1318: --json prints { bot: { id, name, agent, paused, launch, tidyUp } }; tidyUp is { on, every, since? } with its defaults filled in (on, each night), or null for an agent without Tidy-up.'
    ],
    examples: ['orca bot show --bot Beacon', 'orca bot show --bot Beacon --json']
  }
]
