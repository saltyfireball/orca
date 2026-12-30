// BAD-2120: every checkout inside a workspace folder, read from the folder itself, so ignored and
// tracked places count and a checkout whose own Git link is broken is still searched.
import { lstat, readdir } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, posix } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isRegenerableEntry } from '../../git/worktrees/removal/regenerable-local-paths'

const READ_CONCURRENCY = 32

async function entriesOf(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}

async function hasGitEntry(directory: string): Promise<boolean> {
  try {
    await lstat(join(directory, '.git'))
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

/**
 * Relative paths (with `/`) of the folders below `root` that hold a `.git`. Links are not followed:
 * a delete unlinks them. Dependency, build and cache folders (regenerable-local-paths.ts) are
 * searched one level deep only: a tool fills them, and they are most of a large tree. `within`
 * searches only that folder, itself included.
 */
export async function findNestedCheckouts(
  root: string,
  signal: AbortSignal,
  within = ''
): Promise<string[]> {
  const found: string[] = []
  let level: { path: string; shallow: boolean }[] = [
    { path: within, shallow: isRegenerableEntry(posix.basename(within), true) }
  ]
  while (level.length > 0) {
    const next = await mapWithConcurrency(level, READ_CONCURRENCY, async ({ path, shallow }) => {
      signal.throwIfAborted()
      const entries = await entriesOf(join(root, path))
      if (path && entries.some((entry) => entry.name === '.git')) {
        found.push(path)
      }
      const folders = entries.filter((entry) => entry.isDirectory() && entry.name !== '.git')
      if (!shallow) {
        return folders.map(({ name }) => ({
          path: path ? `${path}/${name}` : name,
          shallow: isRegenerableEntry(name, true)
        }))
      }
      for (const { name } of folders) {
        signal.throwIfAborted()
        if (await hasGitEntry(join(root, path, name))) {
          found.push(`${path}/${name}`)
        }
      }
      return []
    })
    level = next.flat()
  }
  return found.sort()
}
