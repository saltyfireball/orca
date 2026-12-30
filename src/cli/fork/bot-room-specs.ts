// Bot rooms from the CLI (BAD-1092, FORK.md): `orca bot room list|read|members|post|stop|color`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

const TOKEN_NOTE =
  "read, post and stop need the owner token: --owner-token-file <path> (a file only its owner can read, mode 600). Keep it in the file. ORCA_OWNER_TOKEN is read too, for one command in your own terminal; do not export it in a shell profile, since every agent started from that shell could then act as the owner. Your owner mints it in Settings > Blackfish > Owner token. It is never taken on the command line. Without it they are refused; a bot's own room turn answers in the room by its reply, not by this command."
const ROOM_NOTE =
  "<room> is a group room id, a thread id, the group's name (any case), or the first 8 or more characters of one id, as `orca bot room list` prints them. A prefix more than one id starts with is refused with the full ids. --thread <id> picks one of the group's threads."

export const FORK_BOT_ROOM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'room', 'list'],
    summary: 'List the group rooms on this computer, with their threads, members and reply mode',
    usage: 'orca bot room list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Needs no owner token. The reply mode says who a post with no @Name reaches: all members, only those it @mentions, or one bot.'
    ],
    examples: ['orca bot room list --json']
  },
  {
    path: ['bot', 'room', 'members'],
    summary: "List one group room's members and its reply mode",
    usage: 'orca bot room members <room> [--thread <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'room', 'thread'],
    positionalArgs: ['room'],
    notes: [
      ROOM_NOTE,
      'Needs no owner token. Bots on paired computers are listed with that computer.'
    ],
    examples: ['orca bot room members Harbor --json']
  },
  {
    path: ['bot', 'room', 'read'],
    summary: "Read a group room's lines: author, sequence, thread, time, and each bot's reply",
    usage:
      'orca bot room read <room> [--thread <id>] [--before <sequence>] [--limit <n>] [--owner-token-file <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'room', 'thread', 'before', 'limit', 'owner-token-file'],
    positionalArgs: ['room'],
    notes: [
      ROOM_NOTE,
      TOKEN_NOTE,
      "Prints the newest --limit lines (default 40, up to 200) before --before <sequence>, oldest first, with the room's reply mode. Each line says what it is: a person's post, a bot's post, a hand-off (one bot's @Name woke another), a mail turn, an item change, a late worker report or an automation run. A line posted through the owner token reads 'via owner token' (--json: via: owner-token)."
    ],
    examples: [
      'orca bot room read Harbor --limit 20 --owner-token-file ~/.config/room-service/owner-token --json'
    ]
  },
  {
    path: ['bot', 'room', 'post'],
    summary: 'Post into a group room as its owner, or as one of its member bots',
    usage:
      'orca bot room post <room> (--text-file <path> | --text <text>) [--thread <id>] [--as-bot <name>] [--request-id <id>] [--owner-token-file <path>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'room',
      'text',
      'text-file',
      'thread',
      'as-bot',
      'request-id',
      'owner-token-file'
    ],
    positionalArgs: ['room'],
    notes: [
      ROOM_NOTE,
      TOKEN_NOTE,
      "Without --as-bot it is the owner's post: the reply mode and its @Names say which members answer. The members read it as the owner's post sent through the owner token by a tool, not one typed in the app.",
      "--as-bot <name> posts as that member bot instead, for a bot's own service outside Orca: the line is the bot's, shown and quoted to the other members like its replies, never as the owner's words. The bot must be a member of the room. An @Name in it wakes that member as a bot's reply does, under the bot room hop limit, the turn cap and Pause all; with no @Name it wakes no one.",
      '--request-id makes a retry return the post already made.'
    ],
    examples: [
      'orca bot room post Harbor --as-bot Scout --text-file /tmp/standup.md --owner-token-file ~/.config/room-service/owner-token --json'
    ]
  },
  {
    path: ['bot', 'room', 'stop'],
    summary: "Stop a group room's running turns, as its Stop button does",
    usage:
      'orca bot room stop <room> [--thread <id>] [--bot <name>] [--owner-token-file <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'room', 'thread', 'bot', 'owner-token-file'],
    positionalArgs: ['room'],
    notes: [
      ROOM_NOTE,
      TOKEN_NOTE,
      '--bot <name> stops that member only.',
      "It counts only the turns that were running and stopped; --json adds asked (members asked to stop) and each member's wasRunning and stopped."
    ],
    examples: ['orca bot room stop Harbor --owner-token-file ~/.config/room-service/owner-token']
  },
  {
    path: ['bot', 'room', 'color'],
    summary: "Set or clear a group room's color in the Bots sidebar (BAD-1159)",
    usage: 'orca bot room color <room> --color <color> [--owner-token-file <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'room', 'color', 'owner-token-file'],
    positionalArgs: ['room'],
    notes: [
      ROOM_NOTE,
      TOKEN_NOTE.replace('read, post and stop need', 'color needs'),
      "--color takes red, orange, yellow, green, teal, blue, purple, pink, a hex color like #14b8a6, or none to clear it. The group's row gets a left edge, a faint wash and a ring on its members' faces, as a bot's row does. It is saved with the group on its computer, so every computer and phone shows it; the whole group is colored, threads included. In the app: right-click the group, Color, or Manage members."
    ],
    examples: [
      'orca bot room color Harbor --color teal --owner-token-file ~/.config/room-service/owner-token',
      'orca bot room color Harbor --color none --owner-token-file ~/.config/room-service/owner-token'
    ]
  }
]
