// Command guards (FORK.md, BAD-892): the facts behind "a bot may remove its own finished workspace",
// read from Orca's own state (the same rows `orca worktree ps` shows, the bot chat index) and from
// git in the workspace itself, never from the command text beyond the selector it names. Fails
// closed: a fact that cannot be read refuses the removal. Keep electron out of this file.
import { runProcess } from '@orca/process-host'
import { relative, isAbsolute, resolve } from 'node:path'
import type { OwnWorktreeRemovalRequest } from '../../../shared/fork/command-guards-rules'
import {
  decideOwnWorktreeRemoval,
  OWN_WORKTREE_REMOVAL_TIMED_OUT,
  type OwnWorktreeRemovalDecision,
  type OwnWorktreeRemovalFacts
} from '../../../shared/fork/command-guards-own-removal'
import { readCommandGuardGit } from './command-guards-git-state'
import type { OwnRemovalWorkerFacts } from './command-guards-own-worker-slot'

const GIT_TIMEOUT_MS = 15_000
// execFile's default cap: more output than this reads as unreadable.
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024
/** The hook script gives up after 8 s; a check not done by then refuses. */
const DEADLINE_MS = 6_000

/** The part of an agent of a `worktree ps` row this reads. */
export type OwnRemovalPsAgent = { paneKey?: string; address?: string; state?: string }

/** The part of a `worktree ps` row this reads. */
export type OwnRemovalPsRow = {
  worktreeId: string
  bot?: string
  agents: readonly OwnRemovalPsAgent[]
}

export type OwnRemovalHost = {
  /** Every bot on this host. */
  bots: () => readonly { id: string; name: string }[]
  /** The bot id the bot chat index knows for a pane, a chat session, or a worktree a worker made. */
  botIdOfPane: (paneKey: string) => string | null
  botIdOfSession: (sessionId: string) => string | null
  botIdOfWorktree: (worktreeId: string) => string | null
  /** Orca's own resolution of a `--worktree` selector; throws when it names no git worktree. */
  resolveWorktree: (
    selector: string
  ) => Promise<{ id: string; path: string; branch: string; isMainWorktree: boolean }>
  /** `worktree ps` rows of one workspace. */
  psRows: (worktreeId: string) => Promise<readonly OwnRemovalPsRow[]>
  /** BAD-1031: the bot's own finished workers and paired servers; absent keeps the BAD-892 rules. */
  workerFacts?: OwnRemovalWorkerFacts
}

export type OwnRemovalCaller = {
  workspaceId: string
  /** The folder the agent works in. */
  root: string
  paneKey?: string
  sessionId?: string
}

export type OwnRemovalOutcome = {
  decision: OwnWorktreeRemovalDecision
  /** The facts the decision read, for the audit line; null when none could be read. */
  workspace: { id: string; branch: string } | null
  branchDeleted: boolean
}

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string } | null> {
  try {
    const result = await runProcess({
      program: 'git',
      args,
      cwd,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: GIT_MAX_OUTPUT_BYTES,
      killOnOutputLimit: true
    })
    if (result.timedOut || result.outputTruncated || result.signal || result.code === null) {
      return null
    }
    return result.code === 0 ? { code: 0, out: result.stdout } : { code: result.code, out: '' }
  } catch {
    return null
  }
}

/** True when `git status --porcelain` prints nothing (untracked files count); null when unreadable. */
export async function worktreeIsDirty(path: string): Promise<boolean | null> {
  const status = await git(path, ['status', '--porcelain', '--untracked-files=all'])
  return status && status.code === 0 ? status.out.trim().length > 0 : null
}

/** Whether `branch` is contained in the repo's default branch (or its remote copy); null if unknown. */
export async function branchIsMerged(
  path: string,
  branch: string,
  protectedBranches: readonly string[]
): Promise<boolean | null> {
  const known = (await readCommandGuardGit(path)).defaultBranch
  const names = known ? [known] : ['main', 'master']
  if (names.includes(branch) || protectedBranches.includes(branch)) {
    return false
  }
  let sawNo = false
  for (const name of names) {
    for (const base of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
      const exists = await git(path, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
      if (exists?.code !== 0) {
        continue
      }
      const ancestor = await git(path, [
        'merge-base',
        '--is-ancestor',
        `refs/heads/${branch}`,
        base
      ])
      if (ancestor?.code === 0) {
        return true
      }
      sawNo = ancestor?.code === 1 || sawNo
    }
  }
  return sawNo ? false : null
}

/** `structured-agent-session-<id>` of a chat pane key, whatever its tab; the key itself otherwise (BAD-1055). */
function chatPaneBase(paneKey: string): string {
  return paneKey.startsWith('structured-agent-session-') && paneKey.includes(':')
    ? paneKey.slice(0, paneKey.indexOf(':'))
    : paneKey
}

/** An agent that has finished its turn; working, blocked and waiting agents are busy. */
const isIdle = (agent: OwnRemovalPsAgent): boolean => agent.state === 'done'

/** Agents open in the workspace that are not `own` finished, idle workers (BAD-1031). */
function busyAgents(
  rows: readonly OwnRemovalPsRow[],
  worktreeId: string,
  own: (agent: OwnRemovalPsAgent) => boolean
): number {
  return rows
    .filter((row) => row.worktreeId === worktreeId)
    .flatMap((row) => row.agents)
    .filter((agent) => !(isIdle(agent) && own(agent))).length
}

function insidePath(inner: string, outer: string): boolean {
  const rel = relative(resolve(outer), resolve(inner))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Decides one lone `orca worktree rm` from the host's own state. Never throws; refuses on a timeout. */
export async function judgeOwnWorktreeRemoval(
  host: OwnRemovalHost,
  caller: OwnRemovalCaller,
  request: OwnWorktreeRemovalRequest,
  protectedBranches: readonly string[],
  deadlineMs = DEADLINE_MS
): Promise<OwnRemovalOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<OwnRemovalOutcome>((resolveLate) => {
    timer = setTimeout(
      () =>
        resolveLate({
          decision: OWN_WORKTREE_REMOVAL_TIMED_OUT,
          workspace: null,
          branchDeleted: request.deleteBranch
        }),
      deadlineMs
    )
  })
  try {
    return await Promise.race([readAndDecide(host, caller, request, protectedBranches), late])
  } finally {
    clearTimeout(timer)
  }
}

async function readAndDecide(
  host: OwnRemovalHost,
  caller: OwnRemovalCaller,
  request: OwnWorktreeRemovalRequest,
  protectedBranches: readonly string[]
): Promise<OwnRemovalOutcome> {
  const bots = host.bots()
  const nameOf = (id: string | null | undefined): string | null => {
    const found = id ? bots.filter((bot) => bot.id === id) : []
    const name = found[0]?.name
    return name && bots.filter((bot) => bot.name === name).length === 1 ? name : null
  }
  const ownerOf = async (worktreeId: string, rows: readonly OwnRemovalPsRow[]) => {
    const row = rows.find((candidate) => candidate.worktreeId === worktreeId)
    const named = row?.bot && bots.filter((bot) => bot.name === row.bot).length === 1
    return (named ? row.bot : null) ?? nameOf(host.botIdOfWorktree(worktreeId))
  }
  const facts: OwnWorktreeRemovalFacts = {
    callerBot: null,
    target: null,
    targetBot: null,
    callerInsideTarget: false,
    agentsRunning: 0,
    dirty: null,
    deleteBranch: request.deleteBranch,
    branchMerged: null
  }
  let workspace: OwnRemovalOutcome['workspace'] = null
  try {
    facts.callerBot =
      (caller.paneKey ? nameOf(host.botIdOfPane(caller.paneKey)) : null) ??
      (caller.sessionId ? nameOf(host.botIdOfSession(caller.sessionId)) : null) ??
      (await ownerOf(caller.workspaceId, await host.psRows(caller.workspaceId)))
    if (facts.callerBot !== null && request.environment !== undefined) {
      workspace = await readServerFacts(host, facts, facts.callerBot, request)
    } else if (facts.callerBot !== null) {
      const callerBot = facts.callerBot
      const target = await host.resolveWorktree(request.selector)
      if (!target.isMainWorktree) {
        const branch = target.branch.replace(/^refs\/heads\//, '')
        facts.target = { id: target.id, branch }
        workspace = { id: target.id, branch }
        const rows = await host.psRows(target.id)
        facts.targetBot = await ownerOf(target.id, rows)
        facts.callerInsideTarget =
          caller.workspaceId === target.id || insidePath(caller.root, target.path)
        const ownPanes =
          facts.targetBot === callerBot
            ? (host.workerFacts?.ownIdleWorkerPanes?.(target.id, callerBot) ?? new Set<string>())
            : new Set<string>()
        facts.agentsRunning = busyAgents(
          rows,
          target.id,
          (agent) =>
            agent.paneKey !== undefined &&
            (ownPanes.has(agent.paneKey) || ownPanes.has(chatPaneBase(agent.paneKey)))
        )
        if (host.workerFacts?.holdsMovedAgent?.(target.id)) {
          facts.agentsRunning += 1
        }
        facts.dirty = await worktreeIsDirty(target.path)
        if (facts.dirty === true) {
          const leftovers = await host.workerFacts?.localLeftovers?.(target.path)
          if (leftovers) {
            facts.leftovers = leftovers
          }
        }
        facts.branchMerged =
          request.deleteBranch && branch
            ? await branchIsMerged(target.path, branch, protectedBranches)
            : null
      }
    }
  } catch {
    // A fact Orca cannot read leaves the facts as they stand; the decision refuses on them.
  }
  return {
    decision: decideOwnWorktreeRemoval(facts),
    workspace,
    branchDeleted: request.deleteBranch
  }
}

/**
 * BAD-1031: a workspace on a paired server. This machine's records say which bot started its
 * worker; the server answers for the workspace itself: its agents, and its own cleanup's verdict
 * (finished, clean or leftovers only, branch landed). The caller is never inside it.
 */
async function readServerFacts(
  host: OwnRemovalHost,
  facts: OwnWorktreeRemovalFacts,
  callerBot: string,
  request: OwnWorktreeRemovalRequest
): Promise<OwnRemovalOutcome['workspace']> {
  const remote = host.workerFacts?.remote
  const environment =
    remote && request.environment ? await remote.environment(request.environment) : null
  if (!remote || !environment) {
    return null
  }
  const target = await remote.resolveWorktree(environment.id, request.selector)
  if (target.isMainWorktree) {
    return null
  }
  const branch = target.branch.replace(/^refs\/heads\//, '')
  facts.target = { id: target.id, branch }
  facts.server = environment.name
  const workers = remote.ownWorkers(environment.id, target.id, callerBot)
  // BAD-1303: no worker of the bot made it, but the server nests it under the bot's home here.
  // BAD-2235: a server that did not answer in time is not a server that named another owner.
  const verdict = await remote.verdict(environment.id, target.id).catch(() => null)
  // BAD-1314: or the server's records name the bot for workers a bot worker started there.
  const serverWorkers = verdict?.workerBot === callerBot ? new Set(verdict.workerAgents) : null
  const owned = workers.owned || verdict?.parentBot === callerBot || serverWorkers !== null
  facts.targetBot = owned ? callerBot : null
  if (!owned) {
    facts.ownerUnread = verdict === null
    return { id: target.id, branch }
  }
  const rows = await remote.psRows(environment.id, target.id)
  facts.agentsRunning = busyAgents(rows, target.id, (agent) =>
    [agent.address, agent.paneKey].some(
      (name) =>
        name !== undefined &&
        (workers.finishedHandles.has(name) || serverWorkers?.has(name) === true)
    )
  )
  if (!verdict) {
    facts.notFinished = 'its worker cleanup could not be read'
  } else if (!verdict.removable) {
    facts.notFinished = verdict.reason ?? 'its worker cleanup keeps it'
  } else if (verdict.leftoverFiles) {
    facts.leftovers = verdict.leftoverFiles
  }
  facts.dirty = verdict?.removable === true ? false : null
  return { id: target.id, branch }
}
