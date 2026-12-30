// BAD-678 (FORK.md "Turn checkpoints"): putting the working tree back to a checkpoint.
import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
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

/** The first folder on the way to `path` that is a link, relative to the working tree. */
async function linkedParent(workTree: string, path: string): Promise<string | null> {
  const parts = path.split('/').slice(0, -1)
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const folder = parts.slice(0, depth).join('/')
    try {
      // Node reports a Windows junction as a symbolic link too.
      if ((await lstat(join(workTree, folder))).isSymbolicLink()) {
        return folder
      }
    } catch {
      return null
    }
  }
  return null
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
  /** Linked folders (a junction the agent made) whose files were left out of the restore. */
  links: string[]
  /** Files the checkpoint lacks, left because nobody knows who made them (BAD-2233). */
  keptNew: string[]
  /** Files the checkpoint lacks, deleted. */
  deleted: string[]
  /** Files not put back, since a file or folder that stays is in their place. */
  blocked: string[]
}

/** Blobs the restore that an undo to `before` reverses wrote back; it may delete them while unchanged. */
async function broughtBack(
  git: CheckpointGit,
  shadow: Shadow,
  checkpoints: readonly StoredCheckpoint[],
  before: StoredCheckpoint
): Promise<Map<string, string>> {
  const latest = checkpoints.findLast((item) => item.kind === 'restore' && item.undoTo)
  if (latest?.undoTo !== before.id) {
    return new Map()
  }
  const added = async (tree: string) =>
    new Map(
      (await treeDiff(git, shadow, before.tree, tree))
        .filter((item) => item.status === 'A')
        .map((item) => [item.path, item.newSha])
    )
  const after = await added(latest.tree)
  const source = checkpoints.find((item) => item.id === latest.restoredFrom)
  if (!source) {
    return after
  }
  // A file someone made while the restore ran is in the tree after it, not in the one it restored.
  const restored = await added(source.tree)
  return new Map([...after].filter(([path, sha]) => restored.get(path) === sha))
}

/** Whether writing `path` would first remove something that stays: git clears the way with -f. */
async function isInTheWay(
  workTree: string,
  path: string,
  staying: ReadonlySet<string>
): Promise<boolean> {
  const parts = path.split('/')
  for (let depth = 1; depth < parts.length; depth += 1) {
    const above = parts.slice(0, depth).join('/')
    if (staying.has(above)) {
      return true
    }
    const stats = await lstat(join(workTree, above)).catch(() => null)
    if (!stats) {
      return false
    }
    if (stats.isSymbolicLink()) {
      break
    }
    // An ignored or oversized file is in no list, and stays too.
    if (!stats.isDirectory()) {
      return true
    }
  }
  const full = join(workTree, path)
  const stats = await lstat(full).catch(() => null)
  return Boolean(stats?.isDirectory()) && (await readdir(full)).length > 0
}

/**
 * Puts the working tree back to `id`: its files are written back, and with `deleteNew` the files it
 * lacks are deleted. Without, those stay and are named, since they may be the person's own; only an
 * `undo` takes away what the restore it reverses brought back. A checkpoint of the files as they are
 * comes first (so the restore can be undone), and one of the restored state after. Left alone: a file
 * the checkpoint left out because it was ignored or over the size cap then, although it no longer is,
 * and an ignored file on disk that the checkpoint holds an older copy of (an undo of such a restore).
 * A file ignored only after a checkpoint took it is still put back. On Windows nothing is written
 * through a linked folder either (BAD-2176).
 */
export async function restoreCheckpoint(
  git: CheckpointGit,
  shadow: Shadow,
  id: string,
  options: {
    now: number
    maxFileBytes: number
    origin?: CheckpointOrigin
    deleteNew?: boolean
    /** Reverses the latest restore, whose `undoTo` is `id`. */
    undo?: boolean
    /** Git for Windows writes through a junction as if it were a folder; elsewhere git replaces a link. */
    gitFollowsLinks?: boolean
  }
): Promise<RestoreOutcome> {
  const gitFollowsLinks = options.gitFollowsLinks ?? process.platform === 'win32'
  const checkpoints = await listCheckpoints(git, shadow)
  const target = checkpoints.find((item) => item.id === id)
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
  // Written also when nothing changed, or the next undo would reverse an older restore (BAD-2236).
  const recordRestore = async () =>
    (
      await captureCheckpoint(git, shadow, {
        kind: 'restore',
        now: options.now + 1,
        maxFileBytes: options.maxFileBytes,
        dedupe: false,
        origin: { ...options.origin, restoredFrom: target.id, undoTo: pre.id }
      })
    ).checkpoint
  const changes = await treeDiff(git, shadow, pre.tree, target.tree)
  if (changes.length === 0) {
    await recordRestore()
    return {
      target,
      pre,
      preCreated,
      restore: null,
      changedFiles: 0,
      kept: [],
      links: [],
      keptNew: [],
      deleted: [],
      blocked: []
    }
  }
  await inShadow(git, shadow, ['read-tree', target.tree])
  const added = changes.filter((item) => item.status === 'D')
  const leftOut = await leftOutOfCheckpoint(
    git,
    shadow,
    target.id,
    added.map((item) => item.path)
  )
  const restored = options.undo
    ? await broughtBack(git, shadow, checkpoints, target)
    : new Map<string, string>()
  const isNew = (item: (typeof added)[number]) =>
    !options.deleteNew && restored.get(item.path) !== item.oldSha
  const isIgnoredNow = await ignoredNow(git, shadow, pre.id)
  const kept = [...leftOut]
  const removable = added.filter((item) => !leftOut.has(item.path))
  const keptNew = removable.filter(isNew).map((item) => item.path)
  const staying = new Set([...kept, ...keptNew])
  const deleted: string[] = []
  const blocked: string[] = []
  const links = new Set<string>()
  let changedFiles = 0
  const touchedDirs = new Set<string>()
  for (const { path } of removable.filter((item) => !staying.has(item.path))) {
    const dir = await removeTreeFile(shadow.workTree, path)
    if (dir) {
      touchedDirs.add(dir)
      deleted.push(path)
      changedFiles += 1
      continue
    }
    const link = gitFollowsLinks ? await linkedParent(shadow.workTree, path) : null
    if (link) {
      links.add(link)
    }
  }
  await pruneEmptyDirs(shadow.workTree, touchedDirs)
  const writes: string[] = []
  for (const { path } of changes.filter((item) => item.status !== 'D')) {
    const link = gitFollowsLinks ? await linkedParent(shadow.workTree, path) : null
    if (link) {
      links.add(link)
    } else if (isIgnoredNow(path) && (await onDisk(shadow.workTree, path))) {
      kept.push(path)
    } else if (await isInTheWay(shadow.workTree, path, staying)) {
      blocked.push(path)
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
  const after = await recordRestore()
  return {
    target,
    pre,
    preCreated,
    restore: changedFiles > 0 ? after : null,
    changedFiles,
    kept,
    links: [...links],
    keptNew,
    deleted,
    blocked
  }
}
