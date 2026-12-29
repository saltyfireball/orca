// Command guards (FORK.md, BAD-1031): the worker facts a bot's own removal reads beyond the
// workspace rows: which open agents are the bot's own finished workers, and the workspaces of
// workers it started on paired servers. The runtime fills the slot once it settles
// (`command-guards-own-worker-live.ts`); the types here are structural so the guard pulls in no
// runtime code. An empty slot keeps the BAD-892 rules: every open agent refuses, no server is read.
import type { OwnRemovalPsRow } from './command-guards-own-removal'

export type OwnRemovalServerWorkspace = {
  id: string
  path: string
  branch: string
  isMainWorktree: boolean
}

/** The server's own worker cleanup verdict on one workspace, read as a dry run. */
export type OwnRemovalServerVerdict = {
  /** Finished and nothing would be lost: the server's cleanup would remove it. */
  removable: boolean
  /** Why the server keeps it, worded for a person; absent when removable. */
  reason?: string
  /** Uncommitted changes already on a base; the removal snapshots and forces past them (BAD-1165). */
  leftoverFiles?: number
  /** BAD-1303: no worker made it; its parent is this bot's home on the asking machine. */
  parentBot?: string
  /** BAD-1314: the bot the server's own records name for its workers there (one a bot worker started). */
  workerBot?: string
  /** BAD-1314: those workers' finished agents, which may stay open idle. */
  workerAgents?: readonly string[]
}

export type OwnRemovalRemote = {
  /** A paired server by its id or name; null when none or several match. */
  environment: (selector: string) => Promise<{ id: string; name: string } | null>
  resolveWorktree: (environmentId: string, selector: string) => Promise<OwnRemovalServerWorkspace>
  psRows: (environmentId: string, worktreeId: string) => Promise<readonly OwnRemovalPsRow[]>
  /**
   * This machine's records of the workers `bot` started on that server in that workspace: whether
   * there is one, and the agent handles of those that finished.
   */
  ownWorkers: (
    environmentId: string,
    worktreeId: string,
    bot: string
  ) => { owned: boolean; finishedHandles: ReadonlySet<string> }
  verdict: (environmentId: string, worktreeId: string) => Promise<OwnRemovalServerVerdict | null>
}

export type OwnRemovalWorkerFacts = {
  /** Panes of `bot`'s finished workers in the workspace that are not in a turn. */
  ownIdleWorkerPanes?: (worktreeId: string, bot: string) => ReadonlySet<string>
  remote?: OwnRemovalRemote
  /** BAD-2213: an agent moved to another workspace still works in this one's folder. */
  holdsMovedAgent?: (worktreeId: string) => boolean
  /**
   * BAD-1055: for a workspace on this host with uncommitted changes, how many of them are already on
   * a base branch (older versions of a file there, or lines the base has, or a clean landed nested
   * worktree) when nothing else is uncommitted; 0 when something real is, or it cannot be read.
   */
  localLeftovers?: (path: string) => Promise<number>
}

let facts: OwnRemovalWorkerFacts = {}

export function setForkOwnRemovalWorkerFacts(next: OwnRemovalWorkerFacts): void {
  facts = next
}

export function forkOwnRemovalWorkerFacts(): OwnRemovalWorkerFacts {
  return facts
}
