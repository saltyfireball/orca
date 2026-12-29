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

/**
 * Index writes Orca runs by itself (the removal snapshot here; a move's carried patch inlines the
 * same flag) never start core.fsmonitor; a person's add, commit or stash keeps git's (BAD-1586).
 */
export function withFsmonitorOff(args: string[]): string[] {
  return [...FSMONITOR_OFF_ARGS, ...args]
}

// BAD-2212: git diff saves refreshed file times into the index even when told to take no optional lock
// (seen up to git 2.56.1). Without that refresh a name list also holds files that were only touched.
const DIFF_KEEPS_INDEX_ARGS = ['-c', 'diff.autoRefreshIndex=false']
const DIFF_NAME_LISTS = new Set(['--name-only', '--name-status', '--raw'])

/** Worktree reads never start the program core.fsmonitor names, and a diff's text never locks the index. */
export function withFsmonitorOffForReads(args: string[]): string[] {
  const subcommand = args[findGitSubcommandIndex(args)]
  if (subcommand === undefined || !WORKTREE_READ_SUBCOMMANDS.has(subcommand)) {
    return args
  }
  const keepsIndex = subcommand === 'diff' && !args.some((arg) => DIFF_NAME_LISTS.has(arg))
  return [...FSMONITOR_OFF_ARGS, ...(keepsIndex ? DIFF_KEEPS_INDEX_ARGS : []), ...args]
}

/**
 * The automatic fetch's probe with each value's scope: the SSH command, and the other keys that name
 * a program git starts on a fetch (credential helpers, core.gitProxy, a remote's uploadpack, a hook).
 */
export const GIT_SSH_SCOPED_CONFIG_ARGS = [
  'config',
  '--show-scope',
  '--null',
  '--get-regexp',
  '^(core\\.sshcommand|ssh\\.variant|credential\\..*helper|core\\.gitproxy|remote\\..*\\.uploadpack|hook\\..*)$'
]

const REPOSITORY_SCOPES = new Set(['local', 'worktree'])

export type ScopedUnattendedFetchConfig = {
  command: string
  variant?: string
  /** Command-scope config for the fetch's environment, in order; empty when the checkout sets none. */
  config: [key: string, value: string][]
  /** The checkout names a core.gitProxy, so the fetch runs with no proxy command at all. */
  clearGitProxy: boolean
  /** Repository-scope remote.NAME.uploadpack keys; git keeps the first value, so none can be overridden. */
  repositoryUploadPacks: string[]
  /** `hook.NAME.enabled` for each hook the repository names (Git 2.54), which core.hooksPath misses. */
  repositoryHooks: string[]
}

/**
 * Reads the scoped probe. The last system, global or command value of the SSH keys wins; a
 * repository credential helper resets the helper list and replays only the others; repository
 * uploadpack keys are listed so the fetch can refuse.
 */
export function parseScopedGitSshConfig(stdout: string): ScopedUnattendedFetchConfig {
  let command = ''
  let variant: string | undefined
  const helpers: [string, string][] = []
  let repositoryHelper = false
  let clearGitProxy = false
  const repositoryUploadPacks = new Set<string>()
  const repositoryHooks = new Set<string>()
  const fields = stdout.split('\0')
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const repository = REPOSITORY_SCOPES.has(fields[index])
    const entry = fields[index + 1]
    const separator = entry.indexOf('\n')
    const key = separator === -1 ? entry : entry.slice(0, separator)
    const value = separator === -1 ? '' : entry.slice(separator + 1)
    const lower = key.toLowerCase()
    if (lower.startsWith('remote.') && lower.endsWith('.uploadpack')) {
      if (repository) {
        repositoryUploadPacks.add(key)
      }
      continue
    }
    if (lower.startsWith('hook.')) {
      if (repository) {
        repositoryHooks.add(`${key.slice(0, key.lastIndexOf('.'))}.enabled`)
      }
      continue
    }
    if (lower.startsWith('credential.') && lower.endsWith('.helper')) {
      if (repository) {
        repositoryHelper = true
      } else if (fields[index] !== 'command') {
        helpers.push([key, value])
      }
      continue
    }
    if (lower === 'core.gitproxy') {
      clearGitProxy ||= repository
      continue
    }
    if (repository) {
      continue
    }
    if (lower === 'core.sshcommand') {
      command = value
    }
    if (lower === 'ssh.variant') {
      variant = value
    }
  }
  const config: [string, string][] = repositoryHelper ? [['credential.helper', ''], ...helpers] : []
  return {
    command,
    variant,
    config,
    clearGitProxy,
    repositoryUploadPacks: [...repositoryUploadPacks],
    repositoryHooks: [...repositoryHooks]
  }
}
