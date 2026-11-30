// BAD-1189 (FORK.md "Claude models follow the account"): `orca models list`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FORK_MODELS_LIST_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['models', 'list'],
    summary: "List the models an agent's selected account offers on an Orca host",
    usage: 'orca models list [--agent claude|codex|<agent>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'agent'],
    notes: [
      "Asks the host for the agent's model catalog under the account selected there (the list its model pickers show), waiting for a first listing. Each id is what --model accepts.",
      'More marks a model the pickers fold under More models; hidden marks a short name another row already lists by its full id.',
      "With --environment or --pairing-code it lists that paired server's account, not this computer's.",
      '--agent defaults to claude.'
    ],
    examples: [
      'orca models list',
      'orca models list --agent codex --json',
      'orca models list --environment devbox'
    ]
  }
]
