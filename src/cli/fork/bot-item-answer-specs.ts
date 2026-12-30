// Owner token (BAD-737, FORK.md): `orca bot item answer`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FORK_BOT_ITEM_ANSWER_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'item', 'answer'],
    summary: "Answer or comment on a bot's item as its owner, with the owner token",
    usage:
      'orca bot item answer <id> --text <text> [--question <eN>] [--plain] [--owner-message <id> [--owner-chat <id>]] [--owner-quote] [--bot <name>] [--request-id <id>] [--owner-token-file <path>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'text',
      'text-file',
      'question',
      'plain',
      'owner-quote',
      'owner-message',
      'owner-chat',
      'bot',
      'request-id',
      'owner-token-file'
    ],
    booleanFlags: ['plain', 'owner-quote'],
    positionalArgs: ['id'],
    notes: [
      'For a tool that acts for the owner outside Orca, such as an MCP server: it needs no bot chat or terminal, only the owner token. Your owner mints it in Settings > Blackfish > Owner token; none exists until then, and Revoke or a new mint ends the old one.',
      'The token comes from --owner-token-file (a file only its owner can read, mode 600). Keep it in the file. ORCA_OWNER_TOKEN is read too, for one command in your own terminal; do not export it in a shell profile, since every agent started from that shell could then act as the owner. It allows this command and `orca bot room read|post|stop` only; every other owner action stays in Orca.',
      "It is the owner's own comment, as in the item's thread in Orca: on a Needs you item it answers the bot's question, moves the item to In progress and wakes the bot. --question e12 answers that question only (refused if the bot has asked another since); --plain comments without answering. The comment ends with a line saying it came by owner token.",
      '--bot <name> refuses an item of any other bot. --request-id makes a retry return the comment already made.',
      // Fork BAD-1503.
      "An ask or answer that is a hard gate (secrets, sign-ins, money, deletes, force pushes, sending to other people) is refused unless --owner-message <id> names the owner's own message (its `id` in orca chat history --json, where the owner's own messages read by: owner) in a bot's chat on that host (the chat this command runs in, or --owner-chat), typed in the app or on a phone they marked, newer than the ask, with the --text words in it (BAD-1545). --owner-quote alone passes nothing."
    ],
    examples: [
      'orca bot item answer 12 --text "Merge now" --bot Writer --owner-token-file ~/.config/orca-mcp/owner-token --json'
    ]
  }
]
