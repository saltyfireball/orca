// BAD-1208 (FORK.md "Turn checkpoints"): a store's first capture reads every file of the workspace,
// and `git add -A` used to write each one into the empty store as a new loose object (up to 35 s
// for a fresh worktree of a large repo on a laptop SSD). The project's own git already holds every
// committed file, so for that one capture the store borrows the project's object folder through
// `objects/info/alternates`: git then only hashes a committed file and writes nothing for it. Once
// the checkpoint has a ref, one repack copies what the store reaches into its own pack and the
// borrow is dropped, so the store never depends on the project's objects after the capture. The
// project's .git is only read.
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { inShadow, pathExists, type CheckpointGit, type Shadow } from './turn-checkpoint-shadow'

function alternatesFile(shadow: Shadow): string {
  return join(shadow.gitDir, 'objects', 'info', 'alternates')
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
  // One pack thread, since this runs beside the agent's next turn. No delta search (the project's
  // own deltas are reused) and the fastest zlib: a full search took 14 s on a 38,000-file repo,
  // this 5 s, for a pack of 121 MB against 220 MB of loose files.
  await inShadow(
    git,
    shadow,
    ['-c', 'pack.threads=1', '-c', 'pack.compression=1', 'repack', '-a', '-d', '-q', '--window=0'],
    { background: true }
  )
  await rm(file, { force: true })
  try {
    await inShadow(git, shadow, ['rev-list', '--objects', '--all', '--indexed-objects', '--quiet'])
  } catch (error) {
    await writeFile(file, borrowed, { mode: 0o600 })
    throw error
  }
}
