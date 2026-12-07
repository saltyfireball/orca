// Git Orca runs by itself never runs a program a checkout's own .git/config names (FORK.md, BAD-1477).
import { findGitSubcommandIndex } from '../git/commands/git-command-classification'

const FSMONITOR_OFF_ARGS = ['-c', 'core.fsmonitor=false']

// The reads that refresh the index or scan the worktree; `config` is left out, as it would list the override.
const WORKTREE_READ_SUBCOMMANDS = new Set([
  'blame',
  'check-attr',
  'check-ignore',
  'describe',
  'diff',
  'diff-files',
  'diff-index',
  'grep',
  'ls-files',
  'status'
])

/** Worktree reads never start the program core.fsmonitor names. */
export function withFsmonitorOffForReads(args: string[]): string[] {
  const subcommand = args[findGitSubcommandIndex(args)]
  return subcommand !== undefined && WORKTREE_READ_SUBCOMMANDS.has(subcommand)
    ? [...FSMONITOR_OFF_ARGS, ...args]
    : args
}

/** The SSH probe with each value's scope, so an automatic fetch can leave repository scope out. */
export const GIT_SSH_SCOPED_CONFIG_ARGS = [
  'config',
  '--show-scope',
  '--null',
  '--get-regexp',
  '^(core\\.sshcommand|ssh\\.variant)$'
]

const REPOSITORY_SCOPES = new Set(['local', 'worktree'])

/** The last system, global or command value of each key; local and worktree values are skipped. */
export function parseScopedGitSshConfig(stdout: string): { command: string; variant?: string } {
  let command = ''
  let variant: string | undefined
  const fields = stdout.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index]
    const entry = fields[index + 1]
    if (REPOSITORY_SCOPES.has(scope)) {
      continue
    }
    const separator = entry.indexOf('\n')
    const key = entry.slice(0, separator)
    const value = entry.slice(separator + 1)
    if (key === 'core.sshcommand') {
      command = value
    }
    if (key === 'ssh.variant') {
      variant = value
    }
  }
  return { command, variant }
}
