// SLRM-2265 (FORK.md): one host's half of a workspace move. As the source it reports the
// workspace and its chats and hands over a patch of the uncommitted changes and the chat
// transcripts; as the target it applies that patch and files the transcripts where its own
// provider stores look, so a create with `resumeFrom` adopts them. It never commits, resets or
// deletes anything on the source.
import { basename } from 'node:path'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { RuntimeWorktreeRecord } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  WORKTREE_MOVE_DEFAULT_MAX_TOTAL_MB,
  WORKTREE_MOVE_MAX_PATCH_BYTES,
  WORKTREE_MOVE_MAX_TRANSCRIPT_BYTES,
  WORKTREE_MOVE_TRANSCRIPT_AGENTS,
  type WorktreeMoveExportResult,
  type WorktreeMoveInspectResult,
  type WorktreeMoveChat,
  type WorktreeMoveTranscriptAgent,
  type WorktreeMoveTranscriptWire
} from '../../../shared/fork/worktree-move/worktree-move-wire'
import { readBusyChat } from '../restart-guard/busy-chats'
import { worktreeMoveImport, type WorktreeMoveImportDeps } from './worktree-move-import'
import * as moveBase from './worktree-move-base'
import * as moveFilters from '../../../shared/fork/git-checkout-filters'
import { buildWorktreeMovePatch, readWorktreeMoveCarry } from './worktree-move-carry'
import * as moveCarry from './worktree-move-carry'
import * as moveHold from './worktree-move-hold'

export type WorktreeMoveGitOptions = { cwd: string; env?: NodeJS.ProcessEnv }

export type WorktreeMoveFs = {
  size(path: string): Promise<number | null>
  read(path: string): Promise<Buffer>
  write(path: string, data: Buffer | string): Promise<void>
  exists(path: string): Promise<boolean>
  rename(from: string, to: string): Promise<void>
  copy(from: string, to: string): Promise<void>
  tempDir(): Promise<string>
  remove(path: string): Promise<void>
}

export type WorktreeMoveDeps = WorktreeMoveImportDeps & {
  showWorktree(selector: string): Promise<RuntimeWorktreeRecord>
  git(args: string[], options: WorktreeMoveGitOptions): Promise<string>
  gitBuffer(args: string[], options: WorktreeMoveGitOptions): Promise<Buffer>
  records(): readonly AgentSessionRecord[]
  summary(sessionId: string): AgentSessionStatusSummary | undefined
  stopTurn(sessionId: string): Promise<boolean>
  findTranscript(
    agent: WorktreeMoveTranscriptAgent,
    providerSessionId: string,
    cwd: string
  ): Promise<string | null>
  isWslPath(path: string): boolean
  sleep(ms: number): Promise<void>
  /** BAD-1737: the agents working in the workspace's terminals, by name; absent where none are read. */
  terminalAgents?(worktreeId: string): readonly { name: string }[]
  /** BAD-1589: reads and keeps the review base record a move hands over. */
  moveBase?: moveBase.WorktreeMoveBaseDeps
}

/** Untracked file names a dry run lists; the rest are counted. */
const WORKTREE_MOVE_LISTED_UNTRACKED = 200

function isCarriedAgent(agent: string): agent is WorktreeMoveTranscriptAgent {
  return (WORKTREE_MOVE_TRANSCRIPT_AGENTS as readonly string[]).includes(agent)
}

function chatIdentity(record: AgentSessionRecord): {
  agent: string
  providerSessionId: string | null
} {
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  return {
    agent: head?.handle.agent ?? record.provider,
    providerSessionId: head?.handle.nativeId ?? null
  }
}

/** Where a transcript sits below its provider store: Codex keeps its dated folders. */
export function transcriptRelPath(agent: WorktreeMoveTranscriptAgent, path: string): string {
  if (agent === 'codex') {
    const parts = path.split(/[\\/]/)
    const at = parts.lastIndexOf('sessions')
    if (at !== -1 && at < parts.length - 1) {
      return parts.slice(at + 1).join('/')
    }
  }
  return basename(path)
}

export class WorktreeMoveService {
  private readonly deps: WorktreeMoveDeps

  constructor(deps: WorktreeMoveDeps) {
    // BAD-1628: no git here starts a clean or process filter the checkout's own config names.
    const read = (args: string[], cwd: string) => deps.git(args, { cwd })
    const git = moveFilters.withCheckoutFiltersOff(deps.git, read)
    this.deps = {
      ...deps,
      git,
      gitBuffer: moveFilters.withCheckoutFiltersOff(deps.gitBuffer, read)
    }
  }

  private async optionalGit(args: string[], cwd: string): Promise<string | null> {
    try {
      return (await this.deps.git(args, { cwd })).trim() || null
    } catch {
      return null
    }
  }

  private async optionalGitRaw(args: string[], cwd: string): Promise<string | null> {
    try {
      return await this.deps.git(args, { cwd })
    } catch {
      return null
    }
  }

  private treeDeps() {
    return moveCarry.worktreeMoveTreeDeps(this.deps.fs, (args, dir) =>
      this.optionalGitRaw(args, dir)
    )
  }

  private chatsOf(worktreeId: string): AgentSessionRecord[] {
    return this.deps.records().filter((record) => record.location.workspaceId === worktreeId)
  }

  private busy(sessionId: string): boolean {
    const summary = this.deps.summary(sessionId)
    return summary ? readBusyChat(summary) !== null : false
  }

  private name(record: AgentSessionRecord): string {
    const summary = this.deps.summary(record.sessionId)
    return summary?.conversationName?.trim() || record.conversationName?.trim() || record.sessionId
  }

  private async remoteOf(cwd: string, branch: string | null): Promise<string | null> {
    const configured = branch
      ? await this.optionalGit(['config', `branch.${branch}.remote`], cwd)
      : null
    if (configured && configured !== '.') {
      return configured
    }
    const remotes = (await this.optionalGit(['remote'], cwd))?.split('\n').filter(Boolean) ?? []
    if (remotes.includes('origin')) {
      return 'origin'
    }
    return remotes.length === 1 ? remotes[0] : null
  }

  async inspect(selector: string): Promise<WorktreeMoveInspectResult> {
    const worktree = await this.deps.showWorktree(selector)
    const cwd = worktree.git.path
    const branch = await this.optionalGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd)
    const head = (await this.deps.git(['rev-parse', 'HEAD'], { cwd })).trim()
    const upstream = await this.optionalGit(
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      cwd
    )
    const status = await this.deps.git(['status', '--porcelain', '--untracked-files=all'], { cwd })
    const untrackedAll = (
      (await this.optionalGitRaw(['ls-files', '--others', '--exclude-standard', '-z'], cwd)) ?? ''
    )
      .split('\0')
      .filter(Boolean)
    const chats: WorktreeMoveChat[] = []
    for (const record of this.chatsOf(worktree.id)) {
      const { agent, providerSessionId } = chatIdentity(record)
      let transcriptBytes: number | null = null
      if (providerSessionId && isCarriedAgent(agent)) {
        const path = await this.deps.findTranscript(agent, providerSessionId, cwd)
        transcriptBytes = path ? await this.deps.fs.size(path) : null
      }
      chats.push({
        sessionId: record.sessionId,
        agent,
        providerSessionId,
        name: this.name(record),
        busy: this.busy(record.sessionId),
        transcriptBytes
      })
    }
    return {
      worktreeId: worktree.id,
      displayName: worktree.displayName,
      path: cwd,
      branch,
      head,
      repoId: worktree.repoId,
      projectId: worktree.projectId ?? null,
      remote: await this.remoteOf(cwd, branch),
      upstream,
      dirty: status.trim().length > 0,
      untracked: untrackedAll.slice(0, WORKTREE_MOVE_LISTED_UNTRACKED),
      untrackedCount: untrackedAll.length,
      home: this.deps.home(),
      comment: worktree.comment,
      wsl: this.deps.isWslPath(cwd),
      chats,
      ...(await moveCarry.readWorktreeMoveTreeFacts(this.treeDeps(), cwd, untrackedAll))
    }
  }

  private hold(): moveHold.WorktreeMoveHold {
    return {
      chats: (worktreeId) =>
        this.chatsOf(worktreeId).map((record) => ({
          sessionId: record.sessionId,
          name: this.name(record)
        })),
      busy: (sessionId) => this.busy(sessionId),
      stopTurn: (sessionId) => this.deps.stopTurn(sessionId),
      sleep: (ms) => this.deps.sleep(ms),
      terminalAgents: (worktreeId) => this.deps.terminalAgents?.(worktreeId) ?? []
    }
  }

  async export(params: {
    worktree: string
    stopTurns?: boolean
    patch?: boolean
    sessionIds?: string[]
    maxTotalBytes?: number
  }): Promise<WorktreeMoveExportResult> {
    const worktree = await this.deps.showWorktree(params.worktree)
    const cwd = worktree.git.path
    // BAD-1688: the turns stop before any git runs here, so nothing they start can slip between
    // the checks (and the filter probe, at the first git command) and the patch. BAD-1737: every
    // chat of the workspace, carried or not, and a terminal agent working there refuses the export.
    const workspaceChats = this.chatsOf(worktree.id)
    const wanted = new Set(params.sessionIds ?? [])
    const records = workspaceChats.filter((record) => wanted.has(record.sessionId))
    const ids = workspaceChats.map((record) => record.sessionId)
    const hold = this.hold()
    const stopped = params.stopTurns ? await moveHold.stopWorktreeMoveTurns(hold, ids) : []
    moveHold.refuseWorktreeMoveWorkingAgents(hold, worktree.id)
    await moveCarry.refuseWorktreeMoveInProgress(this.treeDeps(), cwd)
    await moveCarry.refuseWorktreeMoveNestedWork(this.treeDeps(), cwd, params.patch === true)
    // Again right before the patch, and after it: a turn that began meanwhile, or what it started.
    moveHold.refuseWorktreeMoveWorkingAgents(hold, worktree.id)
    const patch = params.patch ? await buildWorktreeMovePatch(this.deps, cwd) : null
    const { staged, carried } = await readWorktreeMoveCarry(this.deps, cwd, params.patch === true)
    moveHold.refuseWorktreeMoveWorkingAgents(hold, worktree.id)
    await moveCarry.refuseWorktreeMoveInProgress(this.treeDeps(), cwd)
    if (
      (patch && patch.length > WORKTREE_MOVE_MAX_PATCH_BYTES) ||
      (staged && staged.length > WORKTREE_MOVE_MAX_PATCH_BYTES)
    ) {
      throw new Error('The uncommitted changes are too large to carry as a patch.')
    }
    const budget = params.maxTotalBytes ?? WORKTREE_MOVE_DEFAULT_MAX_TOTAL_MB * 1024 * 1024
    if (patch && patch.length + (staged?.length ?? 0) > budget) {
      throw new Error('The uncommitted changes pass the total size a move may carry.')
    }
    let carriedBytes = (patch?.length ?? 0) + (staged?.length ?? 0)
    const transcripts: WorktreeMoveTranscriptWire[] = []
    const skipped: { sessionId: string; reason: string }[] = []
    for (const record of records) {
      const { agent, providerSessionId } = chatIdentity(record)
      const path =
        providerSessionId && isCarriedAgent(agent)
          ? await this.deps.findTranscript(agent, providerSessionId, cwd)
          : null
      if (!path || !providerSessionId || !isCarriedAgent(agent)) {
        skipped.push({ sessionId: record.sessionId, reason: 'its transcript was not found' })
        continue
      }
      const size = await this.deps.fs.size(path)
      if (size !== null && carriedBytes + size > budget) {
        skipped.push({
          sessionId: record.sessionId,
          reason: 'it would pass the total size a move may carry'
        })
        continue
      }
      const content = await this.deps.fs.read(path)
      if (carriedBytes + content.length > budget) {
        skipped.push({
          sessionId: record.sessionId,
          reason: 'it would pass the total size a move may carry'
        })
        continue
      }
      if (content.length > WORKTREE_MOVE_MAX_TRANSCRIPT_BYTES) {
        skipped.push({
          sessionId: record.sessionId,
          reason: 'its transcript is too large to carry'
        })
        continue
      }
      carriedBytes += content.length
      transcripts.push({
        sessionId: record.sessionId,
        agent,
        providerSessionId,
        name: this.name(record),
        relPath: transcriptRelPath(agent, path),
        content: content.toString('base64')
      })
    }
    return {
      head: (await this.deps.git(['rev-parse', 'HEAD'], { cwd })).trim(),
      patch: patch && patch.length > 0 ? patch.toString('base64') : null,
      patchBytes: patch?.length ?? 0,
      staged: staged && staged.length > 0 ? staged.toString('base64') : null,
      carried,
      creationBase: await moveBase.exportedCreationBase(this.deps.moveBase, worktree.id),
      transcripts,
      skipped,
      stopped
    }
  }

  async import(params: Parameters<typeof worktreeMoveImport>[1]) {
    const worktree = await this.deps.showWorktree(params.worktree)
    const result = await worktreeMoveImport(this.deps, params, worktree.git.path, (args, cwd) =>
      this.deps.git(args, { cwd })
    )
    return moveBase.withCarriedBase(
      result,
      { id: worktree.id, repoId: worktree.repoId, branch: worktree.git.branch },
      params,
      this.deps.moveBase
    )
  }
}
