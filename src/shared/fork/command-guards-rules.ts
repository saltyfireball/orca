// Command guards (FORK.md, BAD-686): the deny rules. `evaluateCommandGuard` reads one shell command
// (see command-guards-shell.ts) and answers allow or deny with the rule and a reason. Pure: the
// host passes in what it knows about the workspace and git, and the command is never run.
import { posix, win32 } from 'node:path'
import type { CommandGuardRuleId } from './command-guards'
import { readShellCommands, type SimpleCommand } from './command-guards-shell'
import {
  forceOnlyHint,
  readOwnWorktreeRemoval,
  type OwnWorktreeRemovalRequest
} from './command-guards-own-removal-request'
import { GUARD_SETTING_ARG, ownerCommandVerdict } from './command-guards-guards-cli'
import { pauseAllVerdicts } from './command-guards-pause-all-file'
import { isTopLevel } from './command-guards-place'
import { DELETERS, baseName, brief, plainName } from './command-guards-words'
import { containerTargets } from './command-guards-containers'
import { stopProcessesVerdict } from './command-guards-stop-processes'
import { deletesByForce } from './command-guards-unseen'
import { unreadableVerdict } from './command-guards-unreadable'

export { readOwnWorktreeRemoval }

export type CommandGuardGit = {
  /** The branch checked out in the directory; null when detached or not a repo. */
  current: string | null
  /** The repo's default branch when it is known. */
  defaultBranch: string | null
}

export type CommandGuardContext = {
  workspaceRoot: string
  /** The folder the command starts in, when it is not the workspace's own (BAD-2252). */
  startFolder?: string
  home: string | null
  /** Folders where deleting is fine besides the workspace (temp folders, the user's own list). */
  deleteRoots: readonly string[]
  /** Branch names the history rules protect; empty uses each repo's default branch. */
  protectedBranches: readonly string[]
  gitState: (dir: string) => CommandGuardGit
  /** Rules that are off for this workspace. */
  off: ReadonlySet<CommandGuardRuleId>
}

export type { OwnWorktreeRemovalRequest }

export type CommandGuardVerdict =
  | { allowed: true }
  | {
      allowed: false
      rule: CommandGuardRuleId
      reason: string
      /** Set on a lone plain `orca worktree rm`: the host may still allow it (own-removal.ts). */
      ownRemoval?: OwnWorktreeRemovalRequest
    }

const FORCE_PUSH_FLAG = /^--(force|force-with-lease|force-if-includes|mirror)(=.*)?$/
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])

const deny = (rule: CommandGuardRuleId, reason: string): CommandGuardVerdict => ({
  allowed: false,
  rule,
  reason
})

function pathApi(root: string): typeof posix {
  return /^[A-Za-z]:[\\/]|^\\\\/.test(root) ? win32 : posix
}

/** The absolute, normalized path a word names; null when a variable or a missing cwd hides it. */
function resolveWord(word: string, cwd: string | null, ctx: CommandGuardContext): string | null {
  const api = pathApi(ctx.workspaceRoot)
  let text = word
  if (text === '~' || text.startsWith('~/')) {
    text = ctx.home ? ctx.home + text.slice(1) : '$'
  }
  text = text.replace(/^\$(HOME|\{HOME\})(?=\/|$)/, ctx.home ?? '$')
  text = text.replace(/^\$(PWD|\{PWD\})(?=\/|$)/, cwd ?? '$')
  if (/[$`]/.test(text) || text.startsWith('~')) {
    return null
  }
  if (!api.isAbsolute(text)) {
    return cwd === null ? null : api.normalize(api.join(cwd, text))
  }
  return api.normalize(text)
}

function isInside(path: string, root: string, api: typeof posix): boolean {
  const relative = api.relative(root, path)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${api.sep}`) && !api.isAbsolute(relative))
  )
}

function pathArguments(args: readonly string[]): string[] {
  const dashDash = args.indexOf('--')
  return args.filter((arg, index) =>
    dashDash === -1
      ? !arg.startsWith('-')
      : index > dashDash || (index < dashDash && !arg.startsWith('-'))
  )
}

function findTargets(args: readonly string[]): string[] | null {
  const deletes =
    args.includes('-delete') ||
    args.some(
      (arg, i) =>
        /^-(exec|execdir|ok|okdir)$/.test(arg) &&
        DELETERS.has(plainName(baseName(args[i + 1] ?? '')))
    )
  if (!deletes) {
    return null
  }
  const roots: string[] = []
  for (const arg of args) {
    if (arg.startsWith('-') || arg === '(' || arg === '!') {
      break
    }
    roots.push(arg)
  }
  return roots.length > 0 ? roots : ['.']
}

function checkDelete(call: SimpleCommand, ctx: CommandGuardContext): CommandGuardVerdict | null {
  const api = pathApi(ctx.workspaceRoot)
  const targets = call.name === 'find' ? findTargets(call.args) : pathArguments(call.args)
  if (targets === null) {
    return null
  }
  if (call.stdinArgs) {
    return deny(
      'delete-outside-workspace',
      `${call.name} would delete paths read from another command, so Orca cannot check they are inside the workspace.`
    )
  }
  const where = call.container ? ' in a container that has host folders in it' : ''
  for (const target of targets) {
    const place = (word: string, cwd: string | null): string | null => resolveWord(word, cwd, ctx)
    const reached = call.container
      ? containerTargets(target, call.cwd, call.container, api, place)
      : [place(target, call.cwd)]
    for (const resolved of reached) {
      if (resolved === null) {
        return deny(
          'delete-outside-workspace',
          `${call.name} ${target}${where}: Orca cannot tell where this path points (a variable, ~user or an unknown directory).`
        )
      }
      if (
        ![ctx.workspaceRoot, ...ctx.deleteRoots].some((root) =>
          isInside(resolved, api.normalize(root), api)
        )
      ) {
        return deny(
          'delete-outside-workspace',
          `${call.name} would delete ${resolved}${where ? ` (bind-mounted into a container as ${target})` : ''}, which is outside the workspace ${ctx.workspaceRoot}.`
        )
      }
    }
  }
  return null
}

type GitCall = { sub: string; rest: string[]; dir: string | null }

function readGit(call: SimpleCommand, ctx: CommandGuardContext): GitCall | null {
  let dir = call.cwd ?? call.repo ?? null
  let at = call.cwd
  const args = call.args
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '-C') {
      if (!isTopLevel(args[i + 1] ?? '')) {
        at = args[i + 1] === undefined ? null : resolveWord(args[i + 1], at, ctx)
        dir = at
      }
      i += 1
    } else if (GIT_VALUE_OPTIONS.has(arg)) {
      dir = arg === '-c' || arg === '--namespace' ? dir : null
      i += 1
    } else if (arg.startsWith('--git-dir=') || arg.startsWith('--work-tree=')) {
      dir = null
    } else if (!arg.startsWith('-')) {
      return { sub: arg, rest: args.slice(i + 1), dir }
    }
  }
  return null
}

function protectedOn(git: GitCall, ctx: CommandGuardContext): { names: string[]; onIt: boolean } {
  const state = git.dir === null ? { current: null, defaultBranch: null } : ctx.gitState(git.dir)
  const names =
    ctx.protectedBranches.length > 0
      ? [...ctx.protectedBranches]
      : [state.defaultBranch ?? 'main', ...(state.defaultBranch ? [] : ['master'])]
  return {
    names,
    onIt: state.current !== null && names.includes(state.current)
  }
}

/** Only a help flag: the command prints usage and changes nothing. */
const asksOnlyForHelp = (args: readonly string[]): boolean =>
  args.length > 0 && args.every((arg) => arg === '--help' || arg === '-h')

const firstName = (rest: readonly string[]): string | undefined =>
  rest.find((arg) => !arg.startsWith('-'))

function checkGit(
  git: GitCall,
  ctx: CommandGuardContext,
  inContainer: boolean
): CommandGuardVerdict | null {
  const { sub, rest } = git
  if (sub === 'push') {
    const forced =
      rest.some((arg) => FORCE_PUSH_FLAG.test(arg)) ||
      rest.some((arg) => /^-[a-zA-Z]*f[a-zA-Z]*$/.test(arg)) ||
      rest.some((arg) => arg.startsWith('+') && arg.length > 1)
    if (forced) {
      return deny('force-push', 'git push with a force option can overwrite commits on the remote.')
    }
    const { names } = protectedOn(git, ctx)
    const deleting = rest.includes('--delete') || rest.includes('-d')
    const targets = rest.filter((arg) => !arg.startsWith('-'))
    const deleted = targets.find(
      (arg, i) =>
        names.includes(arg.replace(/^:/, '')) && (arg.startsWith(':') || (deleting && i > 0))
    )
    return deleted
      ? deny(
          'default-branch-rewrite',
          `git push would delete the protected branch ${deleted.replace(/^:/, '')}.`
        )
      : null
  }
  if (sub === 'worktree' && rest[0] === 'remove' && !asksOnlyForHelp(rest.slice(1))) {
    return deny(
      'remove-worktree',
      "git worktree remove deletes a worktree, which may be another agent's workspace."
    )
  }
  if (sub === 'filter-branch' || sub === 'filter-repo') {
    return deny('default-branch-rewrite', `git ${sub} rewrites history.`)
  }
  const rewrite =
    sub === 'reset' && rest.includes('--hard')
      ? 'reset --hard'
      : sub === 'commit' && rest.includes('--amend')
        ? 'commit --amend'
        : sub === 'rebase'
          ? 'rebase'
          : null
  // BAD-2252: a container's unknown folder is not this machine's, and stays as it was.
  if (rewrite && git.dir === null && !inContainer && !asksOnlyForHelp(rest)) {
    return deny(
      'default-branch-rewrite',
      `git ${rewrite} rewrites history, and Orca cannot tell which folder it runs in (a variable, cd - or the shell's folder list), so not whether the default branch is checked out there. With the folder written out (git -C /full/path ${rewrite}) it is judged by its branch.`
    )
  }
  const { names, onIt } = protectedOn(git, ctx)
  const here = onIt ? 'the default branch is checked out' : null
  if (here && sub === 'reset' && rest.includes('--hard')) {
    return deny('default-branch-rewrite', `git reset --hard would discard work: ${here}.`)
  }
  if (here && (sub === 'rebase' || (sub === 'commit' && rest.includes('--amend')))) {
    return deny('default-branch-rewrite', `git ${sub} rewrites history: ${here}.`)
  }
  const flags = rest.filter((arg) => arg.startsWith('-'))
  const name = firstName(rest)
  const moves =
    (sub === 'branch' && flags.some((flag) => /^-(f|D|M)$|^--(force|delete)$/.test(flag))) ||
    (sub === 'checkout' && flags.includes('-B')) ||
    (sub === 'switch' && (flags.includes('-C') || flags.includes('--force-create')))
  if (moves && name !== undefined && names.includes(name)) {
    return deny(
      'default-branch-rewrite',
      `git ${sub} would move or delete the protected branch ${name}.`
    )
  }
  if (sub === 'update-ref' && rest.some((arg) => names.some((n) => arg === `refs/heads/${n}`))) {
    return deny('default-branch-rewrite', 'git update-ref would move the protected branch.')
  }
  return null
}

/** `account select` names Claude, or no agent at all (Claude is the default); a flag-less help call selects nothing. */
function selectsClaude(args: readonly string[]): boolean {
  if (asksOnlyForHelp(args.slice(args.indexOf('select') + 1))) {
    return false
  }
  const agent = args.findIndex((arg) => arg === '--agent' || arg.startsWith('--agent='))
  const named =
    agent === -1 ? null : args[agent].includes('=') ? args[agent].split('=')[1] : args[agent + 1]
  return named === null || named === 'claude'
}

function checkOrca(call: SimpleCommand): CommandGuardVerdict | null {
  const words = call.args.filter((arg) => !arg.startsWith('-'))
  if (
    words[0] === 'worktree' &&
    ['rm', 'remove', 'delete'].includes(words[1]) &&
    !asksOnlyForHelp(call.args.slice(call.args.indexOf(words[1]) + 1))
  ) {
    const ownRemoval = readOwnWorktreeRemoval(call)
    return {
      ...deny(
        'remove-worktree',
        `orca worktree rm deletes a workspace, which may be another agent's.${forceOnlyHint(call, ownRemoval)}`
      ),
      ...(ownRemoval ? { ownRemoval } : {})
    }
  }
  // BAD-1060: the selected Claude account moves only by the user's own action (the status bar menu) or
  // a setting; an agent running this would re-route every new chat, terminal and worker.
  if (words[0] === 'account' && words[1] === 'select' && selectsClaude(call.args)) {
    return deny(
      'select-claude-account',
      'orca account select would change which Claude account every new chat, terminal and worker runs on. Ask the user to switch it in the status bar account menu, or to run `orca command-guards allow select-claude-account` for this project.'
    )
  }
  const touchesGuards = call.args.some((arg) => GUARD_SETTING_ARG.test(arg))
  if (words[0] === 'settings' && ['set', 'reset', 'import'].includes(words[1]) && touchesGuards) {
    return deny(
      'guard-config',
      'An agent may not change the command guard, agent hooks or computer-use own-window settings.'
    )
  }
  return words[0] === 'command-guards' && ['allow', 'disallow'].includes(words[1])
    ? deny('guard-config', 'An agent may not change what the command guards allow.')
    : ownerCommandVerdict(call.args, words)
}

/** BAD-2282: a program the command does not show is judged only by words that say what they do. */
function checkUnseen(call: SimpleCommand, ctx: CommandGuardContext): CommandGuardVerdict | null {
  const git = readGit(call, ctx)
  const orca = checkOrca(call)
  const verdict =
    (git && checkGit(git, ctx, call.container !== undefined)) ??
    // `$ADB pair HOST` is another program's word.
    (orca && !orca.allowed && orca.rule !== 'pair-device' ? orca : null) ??
    (deletesByForce(call.args) ? checkDelete({ ...call, name: 'rm' }, ctx) : null)
  return verdict && !verdict.allowed
    ? {
        ...verdict,
        reason: `The command does not show which program ${brief(call.unseen ?? call.name)} is, and the words after it are ones this rule refuses. ${verdict.reason} Write the program's name out if it is another one.`
      }
    : null
}

/** Allow or deny one shell command the agent is about to run in the workspace. */
export function evaluateCommandGuard(
  command: string,
  ctx: CommandGuardContext
): CommandGuardVerdict {
  const { commands, problem } = readShellCommands(
    command,
    ctx.startFolder ?? ctx.workspaceRoot,
    ctx.home
  )
  const verdicts: (CommandGuardVerdict | null)[] = commands.map((call) => {
    if (DELETERS.has(call.name) || call.name === 'find') {
      return checkDelete(call, ctx)
    }
    if (call.name === 'git') {
      const git = readGit(call, ctx)
      return git ? checkGit(git, ctx, call.container !== undefined) : null
    }
    if (call.unseen !== undefined) {
      return checkUnseen(call, ctx)
    }
    return call.name === 'orca' ? checkOrca(call) : stopProcessesVerdict(call)
  })
  verdicts.unshift(...pauseAllVerdicts(commands, command)) // BAD-1445: first, so it names Pause all
  verdicts.push(unreadableVerdict(problem)) // BAD-1480: command-guards-unreadable.ts
  const denied = verdicts.flatMap((verdict) =>
    verdict && !verdict.allowed && !ctx.off.has(verdict.rule) ? [verdict] : []
  )
  const firm = denied.find((verdict) => !verdict.allowed && !verdict.ownRemoval)
  const pending = denied.filter((verdict) => !verdict.allowed && verdict.ownRemoval)
  if (firm) {
    return firm
  }
  if (pending.length > 1) {
    return deny('remove-worktree', 'Remove one workspace per command: this one removes several.')
  }
  return pending[0] ?? { allowed: true }
}
