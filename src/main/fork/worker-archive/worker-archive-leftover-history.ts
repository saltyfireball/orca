// Worker archive (FORK.md, BAD-1055): the base history reads behind a leftover file: the blobs a
// path had on a base, and the lines a working or staged copy adds to HEAD.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { NO_DIFF_PROGRAM_ARGS } from '#shared/fork/git-checkout-filters'
import { tryGit, type LostWorkGit } from '../lost-work/lost-work-git'

const HISTORY_COMMITS = 200
/** Past this size a changed file is not compared line by line. */
const MAX_DIFF_CHARS = 512 * 1024
const NULL_OID = /^0+$/

/** Every blob `path` had in the last commits of `base` (`git log base --raw -- path`). */
export async function historyBlobs(
  git: LostWorkGit,
  cwd: string,
  base: string,
  path: string,
  signal?: AbortSignal
): Promise<Set<string>> {
  const out = await tryGit(
    git,
    [
      'log',
      `--max-count=${HISTORY_COMMITS}`,
      '--format=',
      '--raw',
      '--no-abbrev',
      '--no-renames',
      base,
      '--',
      `:(literal)${path}`
    ],
    { cwd, signal }
  )
  const blobs = new Set<string>()
  for (const line of (out ?? '').split('\n')) {
    // `:oldmode newmode oldoid newoid status<TAB>path`
    const newOid = line.split('\t')[0].split(' ')[3]
    if (line.startsWith(':') && newOid && !NULL_OID.test(newOid)) {
      blobs.add(newOid)
    }
  }
  return blobs
}

function nonBlank(lines: Iterable<string>): string[] {
  return [...lines].filter((line) => line.trim().length > 0)
}

/** Lines the working copy (or the index) adds to HEAD; null when it cannot be told (binary, huge). */
export async function addedLines(
  git: LostWorkGit,
  cwd: string,
  path: string,
  untracked: boolean,
  cached: boolean,
  signal?: AbortSignal
): Promise<string[] | null> {
  if (untracked) {
    const text = await readFile(join(cwd, path), 'utf8').catch(() => null)
    return text === null || text.length > MAX_DIFF_CHARS || text.includes('\0')
      ? null
      : nonBlank(text.split('\n'))
  }
  const out = await tryGit(
    git,
    [
      'diff',
      ...(cached ? ['--cached'] : ['HEAD']),
      '--unified=0',
      '--no-color',
      ...NO_DIFF_PROGRAM_ARGS,
      '--',
      `:(literal)${path}`
    ],
    { cwd, signal }
  )
  if (out === null || out.length > MAX_DIFF_CHARS || /^Binary files /m.test(out)) {
    return null
  }
  return nonBlank(
    out
      .split('\n')
      .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
      .map((line) => line.slice(1))
  )
}
