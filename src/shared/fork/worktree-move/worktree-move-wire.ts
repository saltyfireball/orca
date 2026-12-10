// SLRM-2265: what the source and target hosts of a workspace move send each other. Each host
// answers for its own workspace and chats; the CLI or desktop that runs the move only relays.
import type { WorktreeMoveInProgress } from './worktree-move-in-progress'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pairingCallerReportParams } from '../pairing-caller-report-params'

/** Agents whose transcripts a move carries; each host adopts them by provider session id. */
export const WORKTREE_MOVE_TRANSCRIPT_AGENTS = ['claude', 'codex'] as const
export type WorktreeMoveTranscriptAgent = (typeof WORKTREE_MOVE_TRANSCRIPT_AGENTS)[number]

/** A transcript larger than this stays behind; the chat is reported as not carried. */
export const WORKTREE_MOVE_MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024
/** Chats whose transcripts one move carries; the rest stay behind. */
export const WORKTREE_MOVE_MAX_TRANSCRIPTS = 50
/** Total decoded bytes of the patch and every transcript of one move (the setting's default). */
export const WORKTREE_MOVE_DEFAULT_MAX_TOTAL_MB = 256
/** The most a caller can ask a host to accept in one move, whatever the setting says. */
export const WORKTREE_MOVE_HARD_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
/** Uncommitted changes larger than this refuse the patch step. */
export const WORKTREE_MOVE_MAX_PATCH_BYTES = 64 * 1024 * 1024

const Selector = lazyZodSchema(() => z.string().trim().min(1).max(4096))
const Id = lazyZodSchema(() => z.string().trim().min(1).max(512))
/** Base64 text, bounded by the byte limits above (4/3 of the bytes, plus padding). */
const Base64 = lazyZodSchema(() =>
  z
    .string()
    .max(Math.ceil((WORKTREE_MOVE_MAX_TRANSCRIPT_BYTES * 4) / 3) + 8)
    .regex(/^[A-Za-z0-9+/=]*$/, 'Expected base64')
)

export const ForkWorktreeMoveInspectParams = lazyZodSchema(() => z.object({ worktree: Selector }))

/**
 * BAD-1620: the target issues a one-use move ticket before it creates the moved workspace.
 * BAD-1689: the ticket names the workspace the move will create (the target's repo and the branch),
 * and an agent's call waits for a person; an older mover sends neither and gets no ticket.
 */
export const ForkWorktreeMoveBeginParams = lazyZodSchema(() =>
  z.object({
    repo: Selector,
    branch: z.string().trim().min(1).max(1024),
    ...pairingCallerReportParams()
  })
)

/** BAD-1620: 32 random bytes in hex, issued by the target's `fork.worktreeMove.begin`. */
export const WorktreeMoveTicket = lazyZodSchema(() => z.string().regex(/^[0-9a-f]{64}$/u))

export const ForkWorktreeMoveExportParams = lazyZodSchema(() =>
  z.object({
    worktree: Selector,
    /** Stop running turns of the carried chats first; without it a busy chat refuses. */
    stopTurns: z.boolean().optional(),
    /** Build a patch of the uncommitted changes (the index and working tree are left as they are). */
    patch: z.boolean().optional(),
    /** The chats whose transcripts to send. */
    sessionIds: z.array(Id).max(WORKTREE_MOVE_MAX_TRANSCRIPTS).optional(),
    /** Total bytes of the patch and transcripts to send; the default is 256 MB. */
    maxTotalBytes: z.number().int().positive().max(WORKTREE_MOVE_HARD_MAX_TOTAL_BYTES).optional()
  })
)

export const WorktreeMoveTranscript = lazyZodSchema(() =>
  z.object({
    sessionId: Id,
    agent: z.enum(WORKTREE_MOVE_TRANSCRIPT_AGENTS),
    providerSessionId: Id,
    name: z.string().max(1000),
    /** Where it sits below the provider's store: a file name (Claude) or `YYYY/MM/DD/<file>` (Codex). */
    relPath: z.string().min(1).max(1024),
    content: Base64
  })
)

export const ForkWorktreeMoveImportParams = lazyZodSchema(() =>
  z.object({
    worktree: Selector,
    patch: Base64.optional(),
    /** BAD-1550: what the source had staged, applied to the target's index after the patch. */
    staged: Base64.optional(),
    sourcePath: z.string().min(1).max(4096),
    sourceHome: z.string().min(1).max(4096),
    rewriteHome: z.boolean().optional(),
    transcripts: z.array(WorktreeMoveTranscript).max(WORKTREE_MOVE_MAX_TRANSCRIPTS).optional(),
    /** Total decoded bytes of the patch and transcripts to accept; the default is 256 MB. */
    maxTotalBytes: z.number().int().positive().max(WORKTREE_MOVE_HARD_MAX_TOTAL_BYTES).optional(),
    /** BAD-1620: the ticket the target issued when this move began; without it no base is kept. */
    moveTicket: WorktreeMoveTicket.optional(),
    /** BAD-1589: the source's review base, kept by a target the move just created. */
    creationBase: z
      .object({
        ref: z.string().trim().min(1).max(200),
        sha: z.string().regex(/^[0-9a-f]{40,64}$/u)
      })
      .optional()
  })
)

export type WorktreeMoveTranscriptWire = z.infer<typeof WorktreeMoveTranscript>

export type WorktreeMoveChat = {
  sessionId: string
  agent: string
  providerSessionId: string | null
  name: string
  busy: boolean
  /** Size of its transcript on the source; null when none was found there. */
  transcriptBytes: number | null
}

/** BAD-1550: a submodule or a repository nested in the workspace, which a patch cannot carry. */
export type WorktreeMoveNestedRepo = {
  path: string
  kind: 'submodule' | 'nested'
  /** What would stay behind in it: 'uncommitted changes', 'commits on no remote', 'unreadable'. */
  work: string[]
}

/** BAD-1550: what a move carried, as the source's own index saw it (each list capped). */
export type WorktreeMoveCarried = {
  /** Commits on no remote, which the push carries. */
  commits: number
  staged: string[]
  unstaged: string[]
  untracked: string[]
  /** Totals, for lists cut at WORKTREE_MOVE_LISTED_FILES. */
  counts: { staged: number; unstaged: number; untracked: number }
}

/** File names a move's carried lists name; the rest are counted. */
export const WORKTREE_MOVE_LISTED_FILES = 200

export type WorktreeMoveInspectResult = {
  worktreeId: string
  displayName: string
  path: string
  /** Null on a detached HEAD. */
  branch: string | null
  head: string
  repoId: string
  projectId: string | null
  /** The remote the branch pushes to: its upstream's, else the only or `origin` remote. */
  remote: string | null
  upstream: string | null
  dirty: boolean
  /** Untracked files that are not ignored: a move's patch carries them (capped; see the count). */
  untracked?: string[]
  untrackedCount?: number
  /** The source host's home folder, for transcript path rewriting. */
  home: string
  comment: string
  /** The workspace runs inside WSL, which a move does not carry. */
  wsl: boolean
  chats: WorktreeMoveChat[]
  /** BAD-1550: submodules and nested repositories (an older source sends none). */
  nestedRepos?: WorktreeMoveNestedRepo[]
  /** BAD-1593: an operation in progress or unmerged files; null when none (an older source sends none). */
  inProgress?: WorktreeMoveInProgress | null
}

export type WorktreeMoveExportResult = {
  head: string
  patch: string | null
  patchBytes: number
  /** BAD-1550: the staged changes alone (git diff --cached HEAD of the real index). */
  staged?: string | null
  carried?: WorktreeMoveCarried
  /** BAD-1589: the source's review base record; absent when it has none or from an older source. */
  creationBase?: { ref: string; sha: string } | null
  transcripts: WorktreeMoveTranscriptWire[]
  skipped: { sessionId: string; reason: string }[]
  stopped: string[]
}

export type WorktreeMoveImportResult = {
  patch: { kind: 'none' } | { kind: 'applied' } | { kind: 'failed'; error: string; savedTo: string }
  /** BAD-1550: the staged changes put back in the index (an older target leaves this out). */
  staged?: { kind: 'none' } | { kind: 'applied' } | { kind: 'failed'; error: string }
  /** BAD-1589: whether the target kept the source's review base (an older target leaves this out). */
  creationBase?: 'kept' | 'not-kept'
  transcripts: {
    sessionId: string
    providerSessionId: string
    agent: WorktreeMoveTranscriptAgent
    written: boolean
    reason?: string
  }[]
}

/** The comment prefix of a moved source workspace. */
export const WORKTREE_MOVED_MARK = '[moved to '

export function worktreeMovedComment(comment: string, targetLabel: string, at: Date): string {
  const mark = `${WORKTREE_MOVED_MARK}${targetLabel} on ${at.toISOString().slice(0, 10)}]`
  return comment.trim() ? `${mark} ${comment.trim()}` : mark
}

export function isWorktreeMovedComment(comment: string): boolean {
  return comment.trimStart().startsWith(WORKTREE_MOVED_MARK)
}
