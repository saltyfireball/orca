// BAD-635 (FORK.md "Bot model from the CLI"): `orca bot set`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'
import { BOT_PROFILE_FLAGS } from './bot-set-profile'

export const FORK_BOT_SET_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'set'],
    summary:
      "Set the model and effort a bot's new chats start on, for one bot or all of them; rename, pause, resume, color or set the purpose of one",
    usage:
      'orca bot set (--bot <name> [--agent <agent>] [--name <new>] [--pause [--yes] | --resume] [--purpose <text> | --purpose-file <path>] [--color <color>] | --all [--agent <agent>]) [--model <id>] [--effort <level>] [--clear] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'bot',
      'all',
      'agent',
      'model',
      'effort',
      'clear',
      ...BOT_PROFILE_FLAGS
    ],
    notes: [
      "The same choice as the model and effort in a bot's settings: saved on the bot (bots.update), used by every new chat it starts. Chats already open keep theirs.",
      '--bot takes a name (any case) or id; --all sets every bot on the host, and --agent limits it to bots of one agent. A model belongs to its agent, so --all --model needs every chosen bot on one agent.',
      '--effort alone keeps the bot model; a new --model without --effort drops the old effort. --clear removes the choice, so its chats start on the native chat defaults (the last model picked in any chat).',
      'With --environment it sets the bots of that paired server. New bots start on the "bot" row of Settings > Blackfish > Launch defaults when it is set.',
      'BAD-873: with --bot, --agent moves the bot to that agent (its new chats start there, and its Home chat is replaced). It takes a bot agent id or the name of a custom ACP agent from `orca agent custom list`; a custom agent picks its own model, so it takes no --model or --effort.',
      'BAD-1096, with --bot only: --name renames the bot (it keeps its id, home folder and chats; a name another bot has, in any case, is refused). --pause stops it taking conversations and drops its unread requests (each sender is told); it prints how many, and needs --yes when there are any, since they are lost. --resume lets it take them again and delivers mail held while paused.',
      'BAD-1159, with --bot only: --color sets the color of its row in the Bots sidebar (a left edge, a faint wash and a ring on its picture), saved on the bot so every computer and phone shows it. It takes red, orange, yellow, green, teal, blue, purple, pink, a hex color like #14b8a6, or none to clear it. A group room takes the same with `orca bot room color`.',
      "--purpose <text> or --purpose-file <path> (relative to the current folder) replaces what the bot is for: the first paragraph of its SOUL.md, the line bot lists show. The rest of SOUL.md is kept as it is; the text becomes one line of at most 1000 characters. The bot's next turn is told SOUL.md changed."
    ],
    examples: [
      'orca bot set --bot Dispatcher --model haiku',
      'orca bot set --bot Lantern --agent pebble',
      'orca bot set --bot Lantern --name Beacon --purpose "Answers questions about the release notes."',
      'orca bot set --bot Beacon --pause --yes',
      'orca bot set --bot Beacon --color teal',
      'orca bot set --all --model claude-opus-5-5 --effort medium',
      'orca bot set --all --clear --environment work-server'
    ]
  }
]
