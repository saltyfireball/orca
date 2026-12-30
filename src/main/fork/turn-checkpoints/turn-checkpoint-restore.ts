// BAD-678 (FORK.md "Turn checkpoints"): putting the working tree back to a checkpoint.
import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import {
  inShadow,
  inTree,
  type CheckpointGit,
  type CheckpointOrigin,
  type Shadow,
  type StoredCheckpoint
} from './turn-checkpoint-shadow'
import { ignoredNow, leftOutOfCheckpoint } from './turn-checkpoint-ignored'
import {
  beginRestore,
  captureCheckpoint,
  dropCheckpoint,
  listCheckpoints,
  treeDiff
} from './turn-checkpoint-store'
import { readUnsaved } from './turn-checkpoint-unsaved'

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
  /** Files left as they are, since they could not be read and so not saved before (BAD-2268). */
  unsaved: string[]
  failure: RestoreFailure | null
}

/** How far a restore came that did not finish (BAD-2268). */
export type RestoreFailure = {
  why: string
  written: string[]
  /** Neither as before nor as in the checkpoint. */
  partly: string[]
  notDone: string[]
  /** Files it set out to change, when what became of them could not be read. */
  unsure: string[]
}

type Progress = Pick<RestoreOutcome, 'kept' | 'keptNew' | 'deleted' | 'blocked' | 'unsaved'> & {
  links: Set<string>
  /** Files that would not go. */
  undeleted: string[]
  writes: string[]
}

/** Git's own words about what went wrong, without the command it ran. */
function gitReason(error: unknown): string {
  const text = errorMessage(error)
  return (/(?:error|fatal): .+/.exec(text)?.[0] ?? text.split('\n')[0]).trim()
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
  if (latest.unfinished) {
    return added(source.tree)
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
  const unsaved = await readUnsaved(git, shadow)
  const begun = await beginRestore(git, shadow, { from: target, pre, now: options.now + 1 })
  const progress: Progress = {
    kept: [],
    links: new Set(),
    keptNew: [],
    deleted: [],
    blocked: [],
    unsaved: [...unsaved.known],
    undeleted: [],
    writes: []
  }
  let failed: { error: unknown } | null = null
  try {
    await changeFiles(git, shadow, { ...options, gitFollowsLinks }, progress, {
      target,
      pre,
      checkpoints,
      isUnsaved: unsaved.isUnsaved
    })
  } catch (error) {
    failed = { error }
  }
  let after: StoredCheckpoint | null = null
  try {
    // Written also when nothing changed, or the next undo would reverse an older restore (BAD-2236).
    after = (
      await captureCheckpoint(git, shadow, {
        kind: 'restore',
        now: options.now + 1,
        maxFileBytes: options.maxFileBytes,
        dedupe: false,
        origin: { ...options.origin, restoredFrom: target.id, undoTo: pre.id }
      })
    ).checkpoint
    await dropCheckpoint(git, shadow, begun)
  } catch (error) {
    // What `beginRestore` noted stays, so an undo still goes back to `pre`.
    failed ??= { error }
  }
  const { links, undeleted, writes, ...left } = progress
  const failure =
    failed || undeleted.length > 0
      ? await readFailure(git, shadow, { failed, progress, target, pre, after })
      : null
  const written = failure ? failure.written.length + failure.partly.length : writes.length
  const changedFiles = left.deleted.length + written
  return {
    target,
    pre,
    preCreated,
    restore: changedFiles > 0 ? after : null,
    changedFiles,
    ...left,
    links: [...links],
    failure
  }
}

async function readFailure(
  git: CheckpointGit,
  shadow: Shadow,
  found: {
    failed: { error: unknown } | null
    progress: Progress
    target: StoredCheckpoint
    pre: StoredCheckpoint
    after: StoredCheckpoint | null
  }
): Promise<RestoreFailure> {
  const { failed, progress, target, pre, after } = found
  const { writes, undeleted } = progress
  const why = failed ? gitReason(failed.error) : 'some files could not be deleted'
  const differs = async (tree: string) =>
    after ? new Set((await treeDiff(git, shadow, tree, after.tree)).map(({ path }) => path)) : null
  const [open, touched] = await Promise.all([differs(target.tree), differs(pre.tree)]).catch(() => [
    null,
    null
  ])
  if (!open || !touched) {
    return { why, written: [], partly: [], notDone: undeleted, unsure: writes }
  }
  return {
    why,
    written: writes.filter((path) => !open.has(path)),
    partly: writes.filter((path) => open.has(path) && touched.has(path)),
    notDone: [...undeleted, ...writes.filter((path) => open.has(path) && !touched.has(path))],
    unsure: []
  }
}

/** Deletes and writes the files, noting each step in `progress`, which a failure leaves as it was. */
async function changeFiles(
  git: CheckpointGit,
  shadow: Shadow,
  options: { deleteNew?: boolean; undo?: boolean; gitFollowsLinks: boolean },
  progress: Progress,
  from: {
    target: StoredCheckpoint
    pre: StoredCheckpoint
    checkpoints: readonly StoredCheckpoint[]
    isUnsaved: (path: string, inPre: boolean) => Promise<boolean>
  }
): Promise<void> {
  const { target, pre, checkpoints } = from
  const { gitFollowsLinks } = options
  const { kept, keptNew, deleted, blocked, links, unsaved } = progress
  const isIgnoredNow = await ignoredNow(git, shadow, pre.id)
  const changes: Awaited<ReturnType<typeof treeDiff>> = []
  const unread = new Set(unsaved)
  for (const item of await treeDiff(git, shadow, pre.tree, target.tree)) {
    if (
      !unread.has(item.path) &&
      !isIgnoredNow(item.path) &&
      (await from.isUnsaved(item.path, item.status !== 'A'))
    ) {
      unread.add(item.path)
      unsaved.push(item.path)
    }
    if (!unread.has(item.path)) {
      changes.push(item)
    }
  }
  if (changes.length === 0) {
    return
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
  kept.push(...leftOut)
  const removable = added.filter((item) => !leftOut.has(item.path))
  keptNew.push(...removable.filter(isNew).map((item) => item.path))
  const staying = new Set([...kept, ...keptNew, ...unsaved])
  const touchedDirs = new Set<string>()
  for (const { path } of removable.filter((item) => !staying.has(item.path))) {
    const dir = await removeTreeFile(shadow.workTree, path)
    if (dir) {
      touchedDirs.add(dir)
      deleted.push(path)
      continue
    }
    const link = gitFollowsLinks ? await linkedParent(shadow.workTree, path) : null
    if (link) {
      links.add(link)
    } else if (await onDisk(shadow.workTree, path)) {
      progress.undeleted.push(path)
      staying.add(path)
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
    progress.writes = writes
    await inTree(git, shadow, ['checkout-index', '-f', '-z', '--stdin'], {
      stdin: `${writes.join('\0')}\0`
    })
  }
}
