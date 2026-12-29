// BAD-678 (FORK.md "Turn checkpoints"): putting the working tree back to a checkpoint.
import { lstat, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import {
  inShadow,
  inTree,
  type CheckpointGit,
  type CheckpointOrigin,
  type Shadow,
  type StoredCheckpoint
} from './turn-checkpoint-shadow'
import { ignoredNow, leftOutOfCheckpoint } from './turn-checkpoint-ignored'
import { captureCheckpoint, listCheckpoints, treeDiff } from './turn-checkpoint-store'

function isSafeRelative(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && part !== '.git')
  )
}

/** Removes one file of the working tree, refusing a path that runs through a symlinked folder. */
async function removeTreeFile(workTree: string, path: string): Promise<string | null> {
  if (!isSafeRelative(path)) {
    return null
  }
  const parts = path.split('/')
  let current = workTree
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        return null
      }
    } catch {
      return null
    }
  }
  const full = join(current, parts.at(-1) ?? '')
  if (!resolve(full).startsWith(`${resolve(workTree)}${sep}`)) {
    return null
  }
  try {
    await rm(full, { force: true })
  } catch {
    return null
  }
  return dirname(full)
}

async function onDisk(workTree: string, path: string): Promise<boolean> {
  return lstat(join(workTree, path)).then(
    () => true,
    () => false
  )
}

async function pruneEmptyDirs(workTree: string, dirs: Set<string>): Promise<void> {
  const root = resolve(workTree)
  const ordered = [...dirs].sort((a, b) => b.length - a.length)
  for (const start of ordered) {
    let current = resolve(start)
    while (current.startsWith(`${root}${sep}`)) {
      try {
        await rmdir(current)
      } catch {
        break
      }
      current = dirname(current)
    }
  }
}

export type RestoreOutcome = {
  target: StoredCheckpoint
  pre: StoredCheckpoint
  preCreated: boolean
  restore: StoredCheckpoint | null
  /** Files deleted or written; skipped ones are not counted. */
  changedFiles: number
  /** Files left as they are: ignored at the checkpoint, or ignored now and newer than it. */
  kept: string[]
}

/**
 * Puts the working tree back to `id`: files the checkpoint lacks are deleted, the rest are written
 * back. A checkpoint of the files as they are comes first (so the restore can be undone), and one
 * of the restored state after. Left alone: a file the checkpoint left out because it was ignored or
 * over the size cap then, although it no longer is, and an ignored file on disk that the checkpoint
 * holds an older copy of (an undo of such a restore). A file ignored only after a checkpoint took it
 * is still put back.
 */
export async function restoreCheckpoint(
  git: CheckpointGit,
  shadow: Shadow,
  id: string,
  options: { now: number; maxFileBytes: number; origin?: CheckpointOrigin }
): Promise<RestoreOutcome> {
  const target = (await listCheckpoints(git, shadow)).find((item) => item.id === id)
  if (!target) {
    throw new Error(`No checkpoint ${id}.`)
  }
  const { checkpoint: pre, created: preCreated } = await captureCheckpoint(git, shadow, {
    kind: 'pre-restore',
    now: options.now,
    maxFileBytes: options.maxFileBytes,
    dedupe: true,
    origin: options.origin
  })
  const changes = await treeDiff(git, shadow, pre.tree, target.tree)
  if (changes.length === 0) {
    return { target, pre, preCreated, restore: null, changedFiles: 0, kept: [] }
  }
  await inShadow(git, shadow, ['read-tree', target.tree])
  const added = changes.filter((item) => item.status === 'D').map((item) => item.path)
  const leftOut = await leftOutOfCheckpoint(git, shadow, target.id, added)
  const isIgnoredNow = await ignoredNow(git, shadow, pre.id)
  const kept = [...leftOut]
  let changedFiles = 0
  const touchedDirs = new Set<string>()
  for (const path of added.filter((item) => !leftOut.has(item))) {
    const dir = await removeTreeFile(shadow.workTree, path)
    if (dir) {
      touchedDirs.add(dir)
      changedFiles += 1
    }
  }
  await pruneEmptyDirs(shadow.workTree, touchedDirs)
  const writes: string[] = []
  for (const { path } of changes.filter((item) => item.status !== 'D')) {
    if (isIgnoredNow(path) && (await onDisk(shadow.workTree, path))) {
      kept.push(path)
    } else {
      writes.push(path)
    }
  }
  if (writes.length > 0) {
    await inTree(git, shadow, ['checkout-index', '-f', '-z', '--stdin'], {
      stdin: `${writes.join('\0')}\0`
    })
    changedFiles += writes.length
  }
  const restored = await captureCheckpoint(git, shadow, {
    kind: 'restore',
    now: options.now + 1,
    maxFileBytes: options.maxFileBytes,
    dedupe: true,
    origin: { ...options.origin, restoredFrom: target.id, undoTo: pre.id }
  })
  return {
    target,
    pre,
    preCreated,
    restore: restored.created ? restored.checkpoint : null,
    changedFiles,
    kept
  }
}
