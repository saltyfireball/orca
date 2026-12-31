// Command guards (FORK.md, BAD-686): the rules wired to this process. The agent hook server asks
// `forkCommandGuardAnswer` before it answers a Claude Code PreToolUse post: a shell command that
// breaks a rule gets a `deny` with the reason (which Claude shows in the chat) and a line in the
// audit list. Everything else gets null and goes on as before. Nothing is ever run: the command
// is read as text. Not a sandbox. Keep electron out of this file.
import { realpath } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import {
  COMMAND_GUARD_RULES,
  commandGuardOffRules,
  isCommandGuardRule,
  parseCommandGuardRules,
  readCommandGuardConfig,
  type CommandGuardConfig,
  type CommandGuardRuleId,
  type CommandGuardSurface,
  type ForkCommandGuardSettings
} from '../../../shared/fork/command-guards'
import { commandGuardFallbackLines } from '../../../shared/fork/command-guards-unanswered'
import { shellCommandOfToolCall } from '../../../shared/fork/command-guards-shell-tools'
import { evaluateCommandGuard } from '../../../shared/fork/command-guards-rules'
import { startForkComputerOwnWindow } from '../computer-own-window/computer-own-window-live'
import { installForkCommandGuardAnswer } from './command-guards-answer-slot'
import type {
  ForkCommandGuardsAllowResult,
  ForkCommandGuardsListResult
} from '../../../shared/fork/command-guards-wire'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { Repo } from '../../../shared/repository/repo-types'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  readAgentHookCwd,
  readAgentToolCall,
  type AgentToolCallOwner
} from '../../agent-hooks/tool-events/agent-tool-call-reader'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  listCommandGuardAudit,
  openCommandGuardAudit,
  recordCommandGuardBlock
} from './command-guards-audit'
import { setCommandGuardFallbackLines } from './command-guards-fallback-file'
import { evaluateWithGitState } from './command-guards-git-state'
import { answerOwnRemoval, type OwnRemovalRuntimeSeam } from './command-guards-own-removal-live'
import {
  resetCommandGuardStart,
  settleCommandGuardStart,
  waitForCommandGuardStart
} from './command-guards-start-wait'
import { forkMovedAgentPlace } from '../moved-agents/moved-agent-place'
import { forkLocalWorkspaceFolder } from '../workspace-folder/workspace-folder-path'
import { noteUnguardedTerminalWorkspace } from './command-guards-terminal-gaps'
import { forkNoteAgentShellAdb } from '../android-clipboard-person/agent-shell-adb'

export type ForkCommandGuardsStore = {
  getSettings: () => unknown
  getRepos?: () => Repo[]
  getBots?: () => readonly { id: string; name: string }[]
  updateSettings?: (
    updates: Partial<ForkCommandGuardSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
}

export type ForkCommandGuardsRuntime = {
  parts: {
    host: {
      requireStore: () => ForkCommandGuardsStore
    }
  }
} & OwnRemovalRuntimeSeam

let runtime: ForkCommandGuardsRuntime | null = null

function settings(): unknown {
  try {
    return runtime?.parts.host.requireStore().getSettings() ?? null
  } catch {
    return null
  }
}

export function commandGuardConfig(): CommandGuardConfig {
  return readCommandGuardConfig(settings())
}

/**
 * Called with the profile store before any chat can start or be restored (`installForkReady`,
 * `installForkHeadlessHost`), and again with the runtime once it settles.
 */
export function startForkCommandGuards(next: ForkCommandGuardsRuntime): void {
  runtime = next
  // BAD-1376: the computer-use own-window setting reads the same store.
  startForkComputerOwnWindow(settings)
  settleCommandGuardStart()
  setCommandGuardFallbackLines(async () =>
    commandGuardFallbackLines(commandGuardConfig(), await tempRoots())
  )
  if (process.env.VITEST) {
    return
  }
  try {
    void openCommandGuardAudit(getProfileUserDataPath())
  } catch (error) {
    console.warn('[fork-command-guards] could not open audit', error)
  }
}

async function tempRoots(): Promise<string[]> {
  if (process.platform === 'win32') {
    return [tmpdir()]
  }
  const named = ['/tmp', '/private/tmp', '/var/tmp', tmpdir()]
  // A folder that is not there needs no entry.
  const real = await Promise.all(named.map((root) => realpath(root).catch(() => null)))
  return [...new Set([...named, ...real.filter((root): root is string => root !== null)])]
}

function denyAnswer(reason: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason
    }
  })
}

/** Where the command starts: `cwd` spelled from `root` when it is inside it, since an agent may name
 *  the folder behind a link. */
async function startFolder(root: string, cwd: unknown): Promise<string> {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd === root) {
    return root
  }
  const [realRoot, realCwd] = await Promise.all(
    [root, cwd].map((folder) => realpath(folder).catch(() => folder))
  )
  const below = relative(realRoot, realCwd)
  const outside = below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)
  return outside ? cwd : join(root, below)
}

type GuardedShellCall = {
  agent: string
  surface: CommandGuardSurface
  command: string
  /** The workspace id the audit and the project allows use (a worktree id, or `folder:<id>`). */
  workspaceId: string
  /** The folder the agent works in. */
  root: string
  /** The folder its shell is in now, as the hook says (BAD-2252); unset, the command starts in `root`. */
  cwd?: unknown
  /** Who is asking, for a bot's own removal (BAD-892). */
  paneKey?: string
  sessionId?: string
  /** BAD-2303: asked only when a rule refuses; false lets the call through. */
  applies?: () => Promise<boolean>
}

/**
 * The deny text when the command breaks a rule, else null; the block is audited. Never throws: a
 * fault in the guard lets the call through. Shared by the terminal hook and the chat hook.
 */
export async function guardShellCommand(call: GuardedShellCall): Promise<string | null> {
  try {
    const settled = commandGuardConfig()
    if (!settled.enabled) {
      return null
    }
    const temp = settled.allowTempDeletes ? await tempRoots() : []
    const start = await startFolder(call.root, call.cwd)
    const verdict = await evaluateWithGitState((gitState) =>
      evaluateCommandGuard(call.command, {
        workspaceRoot: call.root,
        startFolder: start,
        home: homedir() || null,
        deleteRoots: [...settled.deleteRoots, ...temp],
        protectedBranches: settled.protectedBranches,
        gitState,
        off: commandGuardOffRules(settled, getRepoIdFromWorktreeId(call.workspaceId))
      })
    )
    if (verdict.allowed || (call.applies && !(await call.applies()))) {
      return null
    }
    const entry = {
      at: Date.now(),
      agent: call.agent,
      surface: call.surface,
      workspaceId: call.workspaceId,
      rule: verdict.rule,
      command: call.command
    }
    let reason = verdict.reason
    if (verdict.ownRemoval && settled.botOwnWorktreeRemoval) {
      const own = await answerOwnRemoval(
        runtime,
        {
          workspaceId: call.workspaceId,
          root: call.root,
          paneKey: call.paneKey,
          sessionId: call.sessionId
        },
        verdict.ownRemoval,
        settled.protectedBranches
      )
      if (own?.allowed) {
        recordCommandGuardBlock({ ...entry, ...own.audit }, settled.auditLimit)
        return null
      }
      reason = own ? `${verdict.reason} ${own.why}` : reason
    }
    recordCommandGuardBlock({ ...entry, reason }, settled.auditLimit)
    return `Blocked by Orca's command guard (${verdict.rule}): ${reason} Do not retry this command or look for a way around it; tell the user what you wanted to do so they can do it or allow it.`
  } catch (error) {
    console.warn('[fork-command-guards] check failed; the call goes through', error)
    return null
  }
}

/**
 * Hook (the hook server, before plugins): Claude Code's PreToolUse answer when the call breaks a
 * command guard, else null. `decides` is true when the hook script reads Orca's answer, so only
 * then is a block possible. Never throws: a fault in the guard lets the call through.
 */
export async function forkCommandGuardAnswer(
  source: AgentHookSource,
  body: unknown,
  owner: AgentToolCallOwner,
  decides: boolean
): Promise<string | null> {
  try {
    const call = readAgentToolCall(source, body, owner)
    const command =
      call?.phase === 'before'
        ? shellCommandOfToolCall(call.payload.tool, call.payload.input)
        : null
    if (command === null) {
      return null
    }
    forkNoteAgentShellAdb(command) // BAD-1958: whether or not the guards are on or decide
    if (!decides || !owner.worktreeId) {
      return null
    }
    // BAD-2244: a moved terminal still works in the folder it came from, under that project's rules.
    const moved = forkMovedAgentPlace(owner.paneKey, owner.worktreeId)
    const root = moved?.folder ?? forkLocalWorkspaceFolder(owner.worktreeId)
    if (!root) {
      noteUnguardedTerminalWorkspace(owner.worktreeId)
      return null
    }
    const reason = await guardShellCommand({
      agent: source,
      surface: 'terminal',
      command,
      workspaceId: moved?.workspaceId ?? owner.worktreeId,
      root,
      cwd: readAgentHookCwd(body),
      paneKey: owner.paneKey
    })
    return reason ? denyAnswer(reason) : null
  } catch (error) {
    console.warn('[fork-command-guards] check failed; the call goes through', error)
    return null
  }
}

/** Stops the guards on this host (its chats' calls go through, and the chats show unguarded). */
export function stopForkCommandGuards(waitMs?: number): void {
  runtime = null
  setCommandGuardFallbackLines(null)
  resetCommandGuardStart(waitMs)
}

/** Whether the guards are running on this host. */
export function forkCommandGuardsRunning(): boolean {
  return runtime !== null
}

/** Whether the guards run here, for a call that is being made now; a starting host is waited for. */
export function forkCommandGuardsReady(): Promise<boolean> {
  return runtime ? Promise.resolve(true) : waitForCommandGuardStart()
}

export function forkCommandGuardList(): ForkCommandGuardsListResult {
  const limit = commandGuardConfig().auditLimit
  return { entries: listCommandGuardAudit(limit), limit }
}

export function commandGuardRepos(): Repo[] {
  try {
    return runtime?.parts.host.requireStore().getRepos?.() ?? []
  } catch {
    return []
  }
}

export const commandGuardRepoName = (repo: Repo): string => repo.displayName || repo.path

function resolveProject(query: string): Repo {
  const lower = query.toLowerCase()
  const all = commandGuardRepos()
  const exact = all.filter(
    (repo) =>
      repo.id === query || repo.path === query || commandGuardRepoName(repo).toLowerCase() === lower
  )
  const found =
    exact.length > 0 ? exact : all.filter((repo) => basename(repo.path).toLowerCase() === lower)
  if (found.length !== 1) {
    throw new Error(
      found.length === 0
        ? `No project "${query.slice(0, 80)}" on this host. Name it by its name, path or id.`
        : `"${query.slice(0, 80)}" names more than one project on this host; use its path or id.`
    )
  }
  return found[0]
}

function ruleList(rules: ReadonlySet<CommandGuardRuleId>): string {
  return COMMAND_GUARD_RULES.filter((rule) => rules.has(rule)).join(',')
}

/** `orca command-guards allow|disallow`: turns a rule off or on for one project, or for all. */
export function forkCommandGuardSetAllow(
  rule: string,
  project: string | undefined,
  allowed: boolean
): ForkCommandGuardsAllowResult {
  if (!runtime) {
    throw new Error('Command guards have not started on this host yet; try again in a moment.')
  }
  if (!isCommandGuardRule(rule)) {
    throw new Error(`No rule "${rule.slice(0, 60)}". Rules: ${COMMAND_GUARD_RULES.join(', ')}.`)
  }
  const store = runtime.parts.host.requireStore()
  if (!store.updateSettings) {
    throw new Error('This host cannot change settings from here.')
  }
  const current = commandGuardConfig()
  const toggle = (rules: ReadonlySet<CommandGuardRuleId>): string => {
    const next = new Set(rules)
    if (allowed) {
      next.add(rule)
    } else {
      next.delete(rule)
    }
    return ruleList(next)
  }
  if (!project) {
    store.updateSettings(
      { forkCommandGuardDisabledRules: toggle(current.disabled) },
      { notifyListeners: true }
    )
    return { rule, project: null, allowed }
  }
  const repo = resolveProject(project)
  const byProject: Record<string, string> = {}
  for (const [id, rules] of Object.entries(current.projectAllowed)) {
    byProject[id] = ruleList(rules)
  }
  byProject[repo.id] = toggle(parseCommandGuardRules(byProject[repo.id]))
  if (!byProject[repo.id]) {
    delete byProject[repo.id]
  }
  store.updateSettings({ forkCommandGuardProjectRules: byProject }, { notifyListeners: true })
  return { rule, project: commandGuardRepoName(repo), allowed }
}

// The hook server asks through the slot (command-guards-answer-slot.ts), filled once this loads.
installForkCommandGuardAnswer(forkCommandGuardAnswer)
