// BAD-1208 (FORK.md "Turn checkpoints"): a store's first capture reads every file of the workspace,
// and `git add -A` used to write each one into the empty store as a new loose object (up to 35 s
// for a fresh worktree of a large repo on a laptop SSD). The project's own git already holds every
// committed file, so for that one capture the store borrows the project's object folder through
// `objects/info/alternates`: git then only hashes a committed file and writes nothing for it. Once
// the checkpoint has a ref, one pack-objects copies what the store reaches into its own pack and
// the borrow is dropped, so the store never depends on the project's objects after the capture and
// holds none of the project's history. The project's .git is only read.
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { inShadow, pathExists, type CheckpointGit, type Shadow } from './turn-checkpoint-shadow'

function alternatesFile(shadow: Shadow): string {
  return join(shadow.gitDir, 'objects', 'info', 'alternates')
}

/** The base names (pack-<hash>) of the store's own packs. */
async function listPacks(packDir: string): Promise<string[]> {
  const names = await readdir(packDir).catch(() => [] as string[])
  return names
    .filter((name) => name.endsWith('.pack'))
    .map((name) => name.slice(0, -'.pack'.length))
}

async function removePack(packDir: string, name: string): Promise<void> {
  // The index goes last, so a reader never finds an index whose pack is gone mid-way.
  for (const ext of ['.keep', '.promisor', '.bitmap', '.rev', '.mtimes', '.pack', '.idx']) {
    await rm(join(packDir, `${name}${ext}`), { force: true })
  }
}

/** The project's object folder, when it is a SHA-1 git repository this store can borrow from. */
async function projectObjects(git: CheckpointGit, shadow: Shadow): Promise<string | null> {
  let out: string
  try {
    out = await git(['rev-parse', '--show-object-format', '--git-path', 'objects'], {
      cwd: shadow.workTree
    })
  } catch {
    // A folder with no git, or a git too old to name its object format.
    return null
  }
  const [format, path] = out.split('\n').map((line) => line.trim())
  if (format !== 'sha1' || !path) {
    return null
  }
  const objects = resolve(shadow.workTree, path)
  // The alternates file is one path per line; a path git would read as quoted is left alone.
  if (/[\n\r]/.test(objects) || objects.startsWith('"') || !(await pathExists(objects))) {
    return null
  }
  return objects === resolve(shadow.gitDir, 'objects') ? null : objects
}

/**
 * Before a capture: a store with no index yet (its first capture) borrows the project's objects.
 * A borrow left by a capture that never finished stays and is settled by this one.
 */
export async function borrowProjectObjects(git: CheckpointGit, shadow: Shadow): Promise<boolean> {
  if (await pathExists(alternatesFile(shadow))) {
    return true
  }
  if (await pathExists(join(shadow.gitDir, 'index'))) {
    return false
  }
  const objects = await projectObjects(git, shadow)
  if (!objects) {
    return false
  }
  await writeFile(alternatesFile(shadow), `${objects}\n`, { mode: 0o600 })
  return true
}

/**
 * After the capture's ref is written: copies every object the store reaches into its own pack,
 * drops the borrow, and proves nothing is missing. On any failure the borrow is put back, so the
 * store stays readable and the next capture tries again.
 */
export async function settleBorrowedObjects(git: CheckpointGit, shadow: Shadow): Promise<void> {
  const file = alternatesFile(shadow)
  if (!(await pathExists(file))) {
    return
  }
  const borrowed = await readFile(file, 'utf8')
  const packDir = join(shadow.gitDir, 'objects', 'pack')
  const oldPacks = await listPacks(packDir)
  // Packs exactly what the store's refs and index reach (the workspace's trees and blobs), copied
  // out of the borrowed objects. Not `repack -a`: that also copies every promisor pack it can see,
  // the project's included, so a partial clone's whole history landed in the store (BAD-1208: 536
  // MB against 112 MB). One pack thread, since this runs beside the agent's next turn; no delta
  // search (the project's own deltas are reused) and the fastest zlib: a full search took 14 s on
  // a 38,000-file repo, this 5 s.
  const packName = (
    await inShadow(
      git,
      shadow,
      [
        '-c',
        'pack.threads=1',
        '-c',
        'pack.compression=1',
        'pack-objects',
        '-q',
        '--revs',
        '--all',
        '--reflog',
        '--indexed-objects',
        '--window=0',
        '--non-empty',
        join(packDir, 'pack')
      ],
      { background: true, stdin: '' }
    )
  ).trim()
  // A pack left by an earlier try is a subset of the new one.
  await Promise.all(
    oldPacks
      .filter((name) => packName && name !== `pack-${packName}`)
      .map((name) => removePack(packDir, name))
  )
  await rm(file, { force: true })
  try {
    // With the borrow gone, a loose object is dropped only when the store's own pack has it.
    await inShadow(git, shadow, ['prune-packed', '-q'])
    await inShadow(git, shadow, ['rev-list', '--objects', '--all', '--indexed-objects', '--quiet'])
  } catch (error) {
    await writeFile(file, borrowed, { mode: 0o600 })
    throw error
  }
}

/**
 * Before the sweep's gc: false while a borrow is unsettled (gc would copy the project's promisor
 * objects in; the next capture settles it). A `.promisor` marker in a store is one an earlier
 * build's `repack -a` copied from a partial-clone project; the store has no promisor remote, and
 * gc keeps every object of a marked pack, so the markers go and gc drops what no checkpoint reaches.
 */
export async function readyForGc(shadow: Shadow): Promise<boolean> {
  if (await pathExists(alternatesFile(shadow))) {
    return false
  }
  const packDir = join(shadow.gitDir, 'objects', 'pack')
  const names = await readdir(packDir).catch(() => [] as string[])
  await Promise.all(
    names
      .filter((name) => name.endsWith('.promisor'))
      .map((name) => rm(join(packDir, name), { force: true }))
  )
  return true
}
