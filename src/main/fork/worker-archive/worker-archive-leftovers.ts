// Worker archive (FORK.md, BAD-1031): uncommitted and untracked changes in a finished worker's
// checkout that are already on a base branch. A worker whose guards only let it stage hands its
// patch to the coordinator, which commits it elsewhere, so the files stay behind for good. A file
// is leftover when its working copy and its staged copy both equal the file on one base (an absent
// file equals an absent one); a nested worktree is leftover when it is clean and its own commits
// are landed. Anything else is real work and still blocks removal. Every failure counts as dirty.
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tryGit, type LostWorkGit } from '../lost-work/lost-work-git'

export type WorkerLeftovers = {
  /** Changes that are on no base: removal would lose them. */
  dirty: number
  /** Changes whose content is already on a base. */
  leftover: number
  /** Clean, landed nested worktrees (absolute paths), removed with the workspace. */
  nestedWorktrees: string[]
}

/** Past this many changed entries the checkout is not inspected file by file. */
const MAX_ENTRIES = 500

type Entry = { xy: string; path: string; from?: string }
type State = { mode: string; oid: string } | null

function readStatus(out: string): Entry[] {
  const fields = out.split('\0')
  const entries: Entry[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]
    if (field.length < 4) {
      continue
    }
    const entry: Entry = { xy: field.slice(0, 2), path: field.slice(3) }
    // A rename or copy is followed by its source path.
    if (field[0] === 'R' || field[0] === 'C') {
      entry.from = fields[(index += 1)]
    }
    entries.push(entry)
  }
  return entries
}

/** `mode oid` per path, from ls-tree (`mode type oid\tpath`) or ls-files -s (`mode oid stage\tpath`). */
function readStates(out: string | null, oidField: number): Map<string, State> | null {
  if (out === null) {
    return null
  }
  const states = new Map<string, State>()
  for (const line of out.split('\0')) {
    const tab = line.indexOf('\t')
    if (tab === -1) {
      continue
    }
    const fields = line.slice(0, tab).split(' ')
    states.set(line.slice(tab + 1), { mode: fields[0], oid: fields[oidField] })
  }
  return states
}

function sameState(left: State, right: State): boolean {
  return left === null || right === null
    ? left === right
    : left.mode === right.mode && left.oid === right.oid
}

/** The working copy as git would store it; null when absent, undefined when it cannot be told. */
async function workingStates(
  git: LostWorkGit,
  cwd: string,
  paths: readonly string[],
  signal?: AbortSignal
): Promise<Map<string, State | undefined>> {
  const states = new Map<string, State | undefined>()
  const files: { path: string; mode: string }[] = []
  for (const path of paths) {
    const info = await lstat(join(cwd, path)).catch(() => null)
    if (!info) {
      states.set(path, null)
    } else if (info.isFile() && !path.includes('\n')) {
      files.push({ path, mode: info.mode & 0o111 ? '100755' : '100644' })
    } else {
      // Symlinks, folders and odd names are not compared: they stay dirty.
      states.set(path, undefined)
    }
  }
  if (files.length > 0) {
    const out = await tryGit(git, ['hash-object', '--stdin-paths'], {
      cwd,
      signal,
      stdin: `${files.map((file) => file.path).join('\n')}\n`
    })
    const oids = out?.trim().split('\n') ?? []
    files.forEach((file, index) => {
      const oid = oids.length === files.length ? oids[index] : undefined
      states.set(file.path, oid ? { mode: file.mode, oid } : undefined)
    })
  }
  return states
}

async function isNestedWorktree(cwd: string, path: string): Promise<boolean> {
  const text = await readFile(join(cwd, path, '.git'), 'utf8').catch(() => '')
  return text.startsWith('gitdir:')
}

/**
 * Sorts the checkout's changes into those already on one of `bases` and the rest. `nestedLanded`
 * judges a nested worktree folder (clean and landed); it is never asked about anything else.
 */
export async function readWorkerLeftovers(
  git: LostWorkGit,
  cwd: string,
  bases: readonly string[],
  nestedLanded: (path: string) => Promise<boolean>,
  signal?: AbortSignal
): Promise<WorkerLeftovers | null> {
  const out = await tryGit(git, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd,
    signal
  })
  if (out === null) {
    return null
  }
  const entries = readStatus(out)
  const result: WorkerLeftovers = { dirty: 0, leftover: 0, nestedWorktrees: [] }
  if (entries.length === 0) {
    return result
  }
  if (bases.length === 0 || entries.length > MAX_ENTRIES) {
    return { ...result, dirty: entries.length }
  }
  const files = entries.filter((entry) => !entry.path.endsWith('/'))
  const paths = [...new Set(files.flatMap((entry) => [entry.path, entry.from ?? []].flat()))]
  const working = await workingStates(git, cwd, paths, signal)
  const index =
    paths.length > 0
      ? readStates(await tryGit(git, ['ls-files', '-s', '-z', '--', ...paths], { cwd, signal }), 1)
      : new Map<string, State>()
  const baseStates: Map<string, State>[] = []
  for (const base of bases) {
    const states =
      paths.length > 0
        ? readStates(
            await tryGit(git, ['ls-tree', '-z', '--full-tree', base, '--', ...paths], {
              cwd,
              signal
            }),
            2
          )
        : new Map<string, State>()
    if (states) {
      baseStates.push(states)
    }
  }
  const onSomeBase = (path: string, staged: boolean): boolean => {
    const work = working.get(path)
    const indexed = index?.get(path) ?? null
    if (work === undefined || (staged && index === null)) {
      return false
    }
    return baseStates.some((states) => {
      const base = states.get(path) ?? null
      // A symlink or submodule on the base is not compared.
      if (base && base.mode !== '100644' && base.mode !== '100755') {
        return false
      }
      return sameState(work, base) && (!staged || sameState(indexed, base))
    })
  }
  for (const entry of entries) {
    if (entry.path.endsWith('/')) {
      const folder = entry.path.slice(0, -1)
      if (
        entry.xy === '??' &&
        (await isNestedWorktree(cwd, folder)) &&
        (await nestedLanded(join(cwd, folder)))
      ) {
        result.leftover += 1
        result.nestedWorktrees.push(join(cwd, folder))
      } else {
        result.dirty += 1
      }
      continue
    }
    const conflicted = entry.xy.includes('U') || entry.xy === 'AA' || entry.xy === 'DD'
    const staged = entry.xy[0] !== ' ' && entry.xy[0] !== '?'
    const landed =
      !conflicted &&
      onSomeBase(entry.path, staged) &&
      (entry.from === undefined || onSomeBase(entry.from, staged))
    if (landed) {
      result.leftover += 1
    } else {
      result.dirty += 1
    }
  }
  return result
}
