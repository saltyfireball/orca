// BAD-2016 (FORK.md "Build slots"): `orca gate run -- CMD` and `orca gate list`.
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const FORK_GATE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['gate', 'run'],
    summary: 'Wait for a build slot on this machine, then run a command in it',
    usage: 'orca gate run [--label <text>] -- <command> [args...]',
    allowedFlags: [...GLOBAL_FLAGS, 'label'],
    notes: [
      'Wrap builds, typechecks and full test suites so parallel agents on one machine take turns instead of starving each other. Settings > Blackfish sets how many run at once (default 2).',
      'Waiting callers start in the order they asked. The command runs with your terminal, in this directory, and its exit code is the exit code of orca gate run.',
      'A caller that crashes frees its slot within 15 seconds. The command is run directly, not through a shell: wrap a pipeline as sh -c "...".',
      'The slots belong to the Orca or orcad this command reaches on this machine; --environment and --pairing-code are ignored.'
    ],
    examples: [
      'orca gate run -- pnpm typecheck',
      'orca gate run --label "unit tests" -- pnpm test',
      'orca gate run -- sh -c "pnpm build && pnpm test"'
    ]
  },
  {
    path: ['gate', 'list'],
    summary: 'List who holds a build slot and who waits',
    usage: 'orca gate list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['orca gate list', 'orca gate list --json']
  }
]

/** The words before `--` on a `gate run` line; the parser never sees the wrapped command. */
export function forkGateCommandHead(argv: string[]): string[] {
  if (argv[0] !== 'gate' || argv[1] !== 'run') {
    return argv
  }
  const split = argv.indexOf('--')
  return split === -1 ? argv : argv.slice(0, split)
}

/** The wrapped command: every word after the first `--`. */
export function forkGateCommandTail(argv: readonly string[]): string[] {
  const split = argv.indexOf('--')
  return split === -1 ? [] : argv.slice(split + 1)
}
