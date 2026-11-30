// BAD-1134 (FORK.md "Turn checkpoints"): the keep rule over every shadow store of this host. Each
// workspace's store starts with a full copy of its files, so short-lived worktrees left a store
// apiece behind them. The sweep (at start, then hourly) deletes the stores of folders that are
// gone and stores whose newest checkpoint expired, prunes old checkpoints, packs loose objects,
// then removes the least recently used stores until the total fits the size cap.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ForkTurnCheckpointConfig } from '../../../shared/fork/turn-checkpoints'
import { pathExists, type CheckpointGit, type Shadow } from './turn-checkpoint-shadow'
import { expiredCheckpoints, listCheckpoints, looseObjectCount } from './turn-checkpoint-store'

/** Loose objects past this count get the store packed even when nothing was pruned. */
export const LOOSE_OBJECTS_PACK_MIN = 256
const MB = 1024 * 1024

export type StoreFacts = {
  shadow: Shadow
  /** The workspace folder is missing while its parent is there: the workspace was removed. */
  folderGone: boolean
  checkpoints: { id: string; createdAt: number }[]
  bytes: number
  looseObjects: number
}

export type SweepPlan = {
  remove: { facts: StoreFacts; reason: 'orphan' | 'expired' }[]
  prune: { facts: StoreFacts; ids: string[] }[]
  pack: StoreFacts[]
}

export type SweepReport = {
  removed: { orphan: number; expired: number; cap: number }
  prunedCheckpoints: number
  packed: number
  bytesBefore: number
  bytesAfter: number
}

type Limits = Pick<ForkTurnCheckpointConfig, 'keep' | 'retentionDays'> & { now: number }

/** Every decision but the size cap, which needs the sizes after packing. */
export function planTurnCheckpointSweep(stores: StoreFacts[], limits: Limits): SweepPlan {
  const plan: SweepPlan = { remove: [], prune: [], pack: [] }
  const cutoff = limits.now - limits.retentionDays * 86_400_000
  for (const facts of stores) {
    const newest = facts.checkpoints.at(-1)
    if (facts.folderGone) {
      plan.remove.push({ facts, reason: 'orphan' })
      continue
    }
    if (newest && newest.createdAt < cutoff) {
      plan.remove.push({ facts, reason: 'expired' })
      continue
    }
    const ids = expiredCheckpoints(facts.checkpoints, limits).map((item) => item.id)
    if (ids.length > 0) {
      plan.prune.push({ facts, ids })
    }
    if (ids.length > 0 || facts.looseObjects >= LOOSE_OBJECTS_PACK_MIN) {
      plan.pack.push(facts)
    }
  }
  return plan
}

/**
 * The stores to remove so the total fits `maxStoreMb`, least recently used first. The most
 * recently used store is never removed, so the workspace in use keeps its undo.
 */
export function planTurnCheckpointCap(stores: StoreFacts[], maxStoreMb: number): StoreFacts[] {
  const lastUsed = (facts: StoreFacts) => facts.checkpoints.at(-1)?.createdAt ?? 0
  const ordered = stores.toSorted((a, b) => lastUsed(a) - lastUsed(b))
  let total = ordered.reduce((sum, facts) => sum + facts.bytes, 0)
  const doomed: StoreFacts[] = []
  for (const facts of ordered.slice(0, -1)) {
    if (total <= maxStoreMb * MB) {
      break
    }
    doomed.push(facts)
    total -= facts.bytes
  }
  return doomed
}

/** Disk bytes under a folder (allocated blocks, else file sizes; symlinks not followed). */
export async function folderBytes(path: string): Promise<number> {
  let total = 0
  let entries: string[]
  try {
    entries = await readdir(path)
  } catch {
    return 0
  }
  for (const name of entries) {
    const full = join(path, name)
    try {
      const info = await lstat(full)
      // A loose object takes a whole block, so sizes alone undercount a store about twice over.
      total += info.isDirectory()
        ? await folderBytes(full)
        : info.blocks > 0
          ? info.blocks * 512
          : info.size
    } catch {
      // Gone since it was listed.
    }
  }
  return total
}

/** What the sweep needs to know about one store; null for a store it cannot read or place. */
export async function readStoreFacts(
  git: CheckpointGit,
  gitDir: string,
  options: { measure: boolean } = { measure: true }
): Promise<StoreFacts | null> {
  let workTree = ''
  try {
    workTree = (await readFile(join(gitDir, 'orca-path'), 'utf8')).trim()
  } catch {
    return null
  }
  if (!workTree) {
    return null
  }
  const shadow = { gitDir, workTree }
  try {
    const checkpoints = (await listCheckpoints(git, shadow)).map(({ id, createdAt }) => ({
      id,
      createdAt
    }))
    return {
      shadow,
      // A missing parent too (an unmounted drive) keeps the store until it expires.
      folderGone: !(await pathExists(workTree)) && (await pathExists(dirname(workTree))),
      checkpoints,
      bytes: options.measure ? await folderBytes(gitDir) : 0,
      looseObjects: options.measure ? await looseObjectCount(git, shadow) : 0
    }
  } catch {
    return null
  }
}

export async function readAllStoreFacts(git: CheckpointGit, root: string): Promise<StoreFacts[]> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return []
  }
  const stores: StoreFacts[] = []
  for (const name of names.filter((entry) => entry.endsWith('.git')).sort()) {
    const facts = await readStoreFacts(git, join(root, name))
    if (facts) {
      stores.push(facts)
    }
  }
  return stores
}
