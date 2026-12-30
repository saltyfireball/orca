// BAD-678 (FORK.md "Turn checkpoints"): the service over the git work. One instance serves one
// host; every workspace's captures and restores run one at a time through its own queue, so a
// capture never reads the files while a restore rewrites them. Pure of electron: the live wiring
// (settings, the agent hook feed, the paths) is in `turn-checkpoint-live.ts`, tests build their own.
import { createHash } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type {
  ForkTurnCheckpointConfig,
  ForkTurnCheckpointsDiffResult,
  ForkTurnCheckpointsListResult,
  ForkTurnCheckpointsRestoreResult
} from '../../../shared/fork/turn-checkpoints'
import { diffCheckpoint } from './turn-checkpoint-diff'
import {
  restoreCheckpoint,
  type RestoreFailure,
  type RestoreOutcome
} from './turn-checkpoint-restore'
import type {
  CheckpointGit,
  CheckpointOrigin,
  Shadow,
  StoredCheckpoint
} from './turn-checkpoint-shadow'
import {
  captureCheckpoint,
  listCheckpoints,
  packStore,
  pruneCheckpoints,
  publicCheckpoint
} from './turn-checkpoint-store'
import {
  planTurnCheckpointCap,
  planTurnCheckpointSweep,
  readAllStoreFacts,
  readStoreFacts,
  type SweepReport
} from './turn-checkpoint-sweep'

export type TurnCheckpointServiceDeps = {
  git: CheckpointGit
  /** The folder holding one shadow store per workspace. */
  root: string
  config: () => ForkTurnCheckpointConfig
  now: () => number
  /** Agents that look busy in the workspace's folder right now (their ids or names). */
  busyAgents: (workspacePath: string) => string[]
  /** Whether git writes through a linked folder; unset is Windows only (BAD-2176). */
  gitFollowsLinks?: boolean
}

export type TurnCheckpointService = ReturnType<typeof createTurnCheckpointService>

const MB = 1024 * 1024

/** The shadow store for a workspace folder; the name is a hash so nothing about the path leaks. */
export function shadowFor(root: string, workspacePath: string): Shadow {
  const workTree = resolve(workspacePath)
  const name = createHash('sha256').update(workTree).digest('hex').slice(0, 24)
  return { gitDir: join(root, `${name}.git`), workTree }
}

const NAMED_PATHS = 5

function nameSome(paths: readonly string[]): string {
  const more = paths.length - NAMED_PATHS
  return `${paths.slice(0, NAMED_PATHS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

function restoreNote(outcome: RestoreOutcome): string | null {
  const { target, pre, changedFiles, kept, links, keptNew, deleted, blocked, unsaved } = outcome
  const lines: string[] = []
  if (links.length > 0) {
    lines.push(
      `Not restored, because it is a link to another folder: ${nameSome(links)}. ` +
        'Remove the link and restore again.'
    )
  }
  if (unsaved.length > 0) {
    lines.push(
      `Left as they are, because Orca could not read them and so not save them first: ${nameSome(unsaved)}.`
    )
  }
  if (kept.length > 0) {
    lines.push(`Left as they are (ignored, or over the size limit): ${nameSome(kept)}.`)
  }
  if (keptNew.length > 0) {
    lines.push(
      `Kept, because the checkpoint does not have them and Orca cannot tell who made them: ${nameSome(keptNew)}. ` +
        `To list every one: orca checkpoint diff ${target.id} --now. ` +
        `To delete them too: orca checkpoint restore ${target.id} --delete-new.`
    )
  }
  if (blocked.length > 0) {
    lines.push(`Not put back, because something that was kept is in the way: ${nameSome(blocked)}.`)
  }
  if (deleted.length > 0) {
    const more = deleted.length > NAMED_PATHS
    lines.push(
      `Deleted: ${nameSome(deleted)}.${more ? ` To list every one: orca checkpoint diff ${pre.id} --now.` : ''}`
    )
  }
  if (changedFiles === 0) {
    lines.push(
      lines.length > 0
        ? 'Nothing else changed.'
        : 'The files already match this checkpoint; nothing changed.'
    )
  }
  return lines.length > 0 ? lines.join(' ') : null
}

/** What a restore that stopped part way did, did not do, and how to go on (BAD-2268). */
function failureText(outcome: RestoreOutcome, failure: RestoreFailure): string {
  const { target, deleted, changedFiles, unsaved } = outcome
  const { why, written, partly, notDone, unsure } = failure
  const named: [string, readonly string[]][] = [
    ['Changed', written],
    ['Deleted', deleted],
    ['Changed only in part', partly],
    ['Not changed', notDone],
    ['Left as they are, because Orca could not read them', unsaved],
    ['May be changed, Orca could not check', unsure]
  ]
  return [
    `The restore did not finish: ${why.replace(/\.$/, '')}.`,
    ...named.flatMap(([label, paths]) =>
      paths.length > 0 ? [`${label}: ${nameSome(paths)}.`] : []
    ),
    changedFiles === 0 && unsure.length === 0
      ? 'Nothing was changed.'
      : 'To put the files back as they were before it: orca checkpoint undo.',
    `To try again: orca checkpoint restore ${target.id}.`
  ].join(' ')
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** A home folder or a drive root is no workspace: snapshotting it would read the whole machine. */
export function isTooBroadForCheckpoints(workspacePath: string): boolean {
  const resolved = resolve(workspacePath)
  const parts = resolved.split(/[\\/]+/).filter(Boolean)
  return parts.length < 2 || resolved === resolve(homedir())
}

export function createTurnCheckpointService(deps: TurnCheckpointServiceDeps) {
  const queues = new Map<string, Promise<unknown>>()

  function enqueue<T>(workspacePath: string, task: () => Promise<T>): Promise<T> {
    const key = resolve(workspacePath)
    const run = (queues.get(key) ?? Promise.resolve()).then(task, task)
    const tail = run.catch(() => undefined)
    queues.set(key, tail)
    void tail.then(() => {
      if (queues.get(key) === tail) {
        queues.delete(key)
      }
    })
    return run
  }

  function limits() {
    const config = deps.config()
    return { config, maxFileBytes: config.maxFileMb * MB }
  }

  async function usable(workspacePath: string): Promise<boolean> {
    return !isTooBroadForCheckpoints(workspacePath) && (await isDirectory(workspacePath))
  }

  /**
   * Called when an agent in the workspace ends a turn (`kind` 'turn') or starts one with no
   * checkpoint yet (`kind` 'baseline'). Makes at most one checkpoint, and none when the files are
   * the same as the newest checkpoint's. Resolves true when it made one. Never throws.
   */
  function captureForTurn(
    workspacePath: string,
    kind: 'turn' | 'baseline',
    origin: CheckpointOrigin = {}
  ): Promise<boolean> {
    return enqueue(workspacePath, async () => {
      const { config, maxFileBytes } = limits()
      if (!config.enabled || !(await usable(workspacePath))) {
        return false
      }
      const shadow = shadowFor(deps.root, workspacePath)
      try {
        if (kind === 'baseline' && (await listCheckpoints(deps.git, shadow)).length > 0) {
          return false
        }
        const empty = (await listCheckpoints(deps.git, shadow)).length === 0
        const { created } = await captureCheckpoint(deps.git, shadow, {
          kind: kind === 'turn' && empty ? 'baseline' : kind,
          now: deps.now(),
          maxFileBytes,
          dedupe: true,
          origin
        })
        if (created) {
          await pruneCheckpoints(deps.git, shadow, {
            keep: config.keep,
            retentionDays: config.retentionDays,
            now: deps.now()
          })
        }
        return created
      } catch (error) {
        console.warn(`[fork-turn-checkpoints] Could not checkpoint ${workspacePath}`, error)
        return false
      }
    })
  }

  function list(workspacePath: string): Promise<ForkTurnCheckpointsListResult> {
    return enqueue(workspacePath, async () => {
      const { config } = limits()
      const shadow = shadowFor(deps.root, workspacePath)
      const checkpoints = (await listCheckpoints(deps.git, shadow)).map(publicCheckpoint)
      return {
        enabled: config.enabled,
        path: shadow.workTree,
        retentionDays: config.retentionDays,
        keep: config.keep,
        checkpoints: checkpoints.toReversed()
      }
    })
  }

  function diff(
    workspacePath: string,
    id: string,
    options: { now?: boolean; patch?: boolean }
  ): Promise<ForkTurnCheckpointsDiffResult> {
    return enqueue(workspacePath, async () => {
      const { maxFileBytes } = limits()
      const result = await diffCheckpoint(deps.git, shadowFor(deps.root, workspacePath), id, {
        now: options.now === true,
        patch: options.patch === true,
        maxFileBytes
      })
      return {
        checkpoint: publicCheckpoint(result.checkpoint),
        against: result.against,
        files: result.files,
        excludedMergedFiles: result.excludedMergedFiles,
        patch: result.patch,
        patchTruncated: result.patchTruncated
      }
    })
  }

  function refuseWhileBusy(workspacePath: string, force: boolean | undefined): void {
    const busy = deps.busyAgents(workspacePath)
    if (busy.length > 0 && !force) {
      throw new Error(
        `Another agent is working in ${workspacePath} (${busy.slice(0, 3).join(', ')}). ` +
          'Restoring files under it would race its edits. Wait for it to finish, stop it, ' +
          'or pass --force.'
      )
    }
  }

  function restore(
    workspacePath: string,
    id: string,
    options: { force?: boolean; deleteNew?: boolean; undo?: boolean } = {}
  ): Promise<ForkTurnCheckpointsRestoreResult> {
    return enqueue(workspacePath, async () => {
      refuseWhileBusy(workspacePath, options.force)
      const { maxFileBytes } = limits()
      if (!(await usable(workspacePath))) {
        throw new Error(`${workspacePath} is not a folder checkpoints can restore into.`)
      }
      const outcome = await restoreCheckpoint(deps.git, shadowFor(deps.root, workspacePath), id, {
        now: deps.now(),
        maxFileBytes,
        deleteNew: options.deleteNew,
        undo: options.undo,
        gitFollowsLinks: deps.gitFollowsLinks
      })
      if (outcome.failure) {
        throw new Error(failureText(outcome, outcome.failure))
      }
      return {
        restoredTo: publicCheckpoint(outcome.target),
        preRestore: outcome.changedFiles > 0 ? publicCheckpoint(outcome.pre) : null,
        restore: outcome.restore ? publicCheckpoint(outcome.restore) : null,
        changedFiles: outcome.changedFiles,
        note: restoreNote(outcome)
      }
    })
  }

  /** Reverses the latest restore. Run again, it puts the restore back. */
  async function undo(
    workspacePath: string,
    options: { force?: boolean } = {}
  ): Promise<ForkTurnCheckpointsRestoreResult> {
    const shadow = shadowFor(deps.root, workspacePath)
    const all = await enqueue(workspacePath, () => listCheckpoints(deps.git, shadow))
    const restores = all.filter((item) => item.kind === 'restore' && item.undoTo)
    const latest = restores.at(-1)
    if (!latest?.undoTo) {
      throw new Error('There is no restore to undo.')
    }
    const treeBefore = (item: StoredCheckpoint) => all.find(({ id }) => id === item.undoTo)?.tree
    if (!latest.unfinished && treeBefore(latest) === latest.tree) {
      const older = restores.findLast((item) => {
        const tree = treeBefore(item)
        return tree !== undefined && tree !== item.tree
      })
      const olderText = older
        ? ` To put the files back to before the restore of ${new Date(older.createdAt).toISOString()}: orca checkpoint restore ${older.undoTo}.`
        : ''
      return {
        restoredTo: publicCheckpoint(latest),
        preRestore: null,
        restore: null,
        changedFiles: 0,
        note: `The latest restore changed nothing, so there is nothing to undo.${olderText}`
      }
    }
    return restore(workspacePath, latest.undoTo, { ...options, undo: true })
  }

  /**
   * The keep rule (BAD-1134): removes the stores of removed folders and expired stores, prunes
   * old checkpoints, packs loose objects, then fits the total under the size cap. Each store's
   * step runs in its workspace's queue and re-reads the store first, so a capture is never lost.
   */
  async function sweepStores(): Promise<SweepReport> {
    const { config } = limits()
    const now = deps.now()
    const before = await readAllStoreFacts(deps.git, deps.root)
    const report: SweepReport = {
      removed: { orphan: 0, expired: 0, cap: 0 },
      prunedCheckpoints: 0,
      packed: 0,
      bytesBefore: before.reduce((sum, facts) => sum + facts.bytes, 0),
      bytesAfter: 0
    }
    const plan = planTurnCheckpointSweep(before, { ...config, now })
    for (const { facts, reason } of plan.remove) {
      const removed = await enqueue(facts.shadow.workTree, async () => {
        const fresh = await readStoreFacts(deps.git, facts.shadow.gitDir, { measure: false })
        const still = fresh
          ? planTurnCheckpointSweep([fresh], { ...config, now: deps.now() }).remove.length > 0
          : false
        if (still) {
          await rm(facts.shadow.gitDir, { recursive: true, force: true })
        }
        return still
      }).catch(() => false)
      if (removed) {
        report.removed[reason] += 1
      }
    }
    const packing = new Set(plan.pack.map((facts) => facts.shadow.gitDir))
    for (const facts of before.filter((item) => packing.has(item.shadow.gitDir))) {
      await enqueue(facts.shadow.workTree, async () => {
        report.prunedCheckpoints += await pruneCheckpoints(deps.git, facts.shadow, {
          keep: config.keep,
          retentionDays: config.retentionDays,
          now: deps.now()
        })
        await packStore(deps.git, facts.shadow)
        report.packed += 1
      }).catch((error: unknown) => {
        console.warn(`[fork-turn-checkpoints] Could not pack ${facts.shadow.gitDir}`, error)
      })
    }
    const after = await readAllStoreFacts(deps.git, deps.root)
    const doomed = new Set(
      planTurnCheckpointCap(after, config.maxStoreMb).map((facts) => facts.shadow.gitDir)
    )
    for (const facts of after.filter((item) => doomed.has(item.shadow.gitDir))) {
      await enqueue(facts.shadow.workTree, () =>
        rm(facts.shadow.gitDir, { recursive: true, force: true })
      )
        .then(() => {
          report.removed.cap += 1
        })
        .catch(() => undefined)
    }
    report.bytesAfter = after
      .filter((facts) => !doomed.has(facts.shadow.gitDir))
      .reduce((sum, facts) => sum + facts.bytes, 0)
    return report
  }

  return { captureForTurn, list, diff, restore, undo, sweepStores }
}
