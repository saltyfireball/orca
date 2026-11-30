// Limit stops (FORK.md, BAD-1266): `orca chat continue`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FORK_CHAT_CONTINUE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['chat', 'continue'],
    summary: 'Continue a chat stopped at its usage limit now, as its Continue button does',
    usage:
      'orca chat continue <id> [--account <id|email|system>] [--model <id>] [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'account', 'model'],
    positionalArgs: ['id'],
    notes: [
      "<id> is the chat's `orca_session_id:` ID from `orca agent list` or `orca bot chats`, which also show a chat stopped at its usage limit, its reset and the command to continue it.",
      'It sends the chat its usage-limit continue, as the Continue button under the stopped turn does. The messages held behind the stopped turn go once that turn ends.',
      '--account first moves a Claude chat to that account of the host that runs it (as `orca account move`); --model first switches its model. Either one that fails stops the command before anything is sent.',
      'A chat that is not stopped at a usage limit answers so and exits 0. With --environment it continues a chat on that paired host.'
    ],
    examples: [
      'orca chat continue orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595',
      'orca chat continue orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --account second@example.com',
      'orca chat continue orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --model claude-sonnet-5-5 --environment lab-server'
    ]
  }
]
