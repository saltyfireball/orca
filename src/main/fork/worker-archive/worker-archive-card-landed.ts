// Worker archive (FORK.md, BAD-1165): uncommitted files whose work reached a base under the
// workspace's card and was changed again there afterwards. A worker that may not commit hands its
// patch back and leaves it in the checkout; the coordinator lands it as a commit named for the card,
// and later commits for the same card change some of those files again, so they match no version
// on the base. Such a file is leftover when HEAD is on the base and a commit after HEAD on that base,
// whose subject starts with one of the workspace's card keys, changed it. The card keys are those
// in the workspace's branch name and those leading the commits after HEAD that brought a file of
// the checkout to exactly its base content (proof the patch landed). Anything else stays dirty.
import { tryGit, type LostWorkGit } from '../lost-work/lost-work-git'

/** Commits after HEAD read per base. */
const MAX_COMMITS = 1000
const CARD_KEY = /[A-Z][A-Z0-9]*-\d+/g
const LEADING_CARD_KEY = /^([A-Z][A-Z0-9]*-\d+)(?![\w-])/

type Touch = { key: string | null; paths: string[] }

/** Commits in `HEAD..base` that change any of `paths`, each with the card key leading its subject. */
async function touchesAfterHead(
  git: LostWorkGit,
  cwd: string,
  base: string,
  paths: readonly string[],
  signal?: AbortSignal
): Promise<Touch[] | null> {
  const out = await tryGit(
    git,
    [
      '-c',
      'core.quotePath=false',
      'log',
      `--max-count=${MAX_COMMITS}`,
      '--no-renames',
      '--format=%x00%s',
      '--name-only',
      `HEAD..${base}`,
      '--',
      ...paths.map((path) => `:(literal)${path}`)
    ],
    { cwd, signal }
  )
  if (out === null) {
    return null
  }
  return out
    .split('\0')
    .slice(1)
    .map((chunk) => {
      const [subject = '', ...rest] = chunk.split('\n')
      return {
        key: LEADING_CARD_KEY.exec(subject)?.[1] ?? null,
        paths: rest.filter((line) => line.length > 0)
      }
    })
}

/**
 * Of `pending` (changed paths on no base by content), those a commit of the workspace's card
 * changed after HEAD on `base`. `identical` are the paths whose working and staged copies equal
 * `base`'s. Empty when HEAD is not on `base` or git cannot say.
 */
export async function readCardLandedPaths(
  git: LostWorkGit,
  cwd: string,
  base: string,
  identical: readonly string[],
  pending: readonly string[],
  signal?: AbortSignal
): Promise<Set<string>> {
  const landed = new Set<string>()
  if (pending.length === 0 || pending.some((path) => path.includes('\n'))) {
    return landed
  }
  const onBase = await tryGit(git, ['merge-base', '--is-ancestor', 'HEAD', base], {
    cwd,
    signal
  })
  if (onBase === null) {
    return landed
  }
  const touches = await touchesAfterHead(git, cwd, base, [...identical, ...pending], signal)
  if (!touches) {
    return landed
  }
  const branch = await tryGit(git, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd, signal })
  const keys = new Set(branch?.match(CARD_KEY) ?? [])
  const identicalSet = new Set(identical)
  for (const touch of touches) {
    if (touch.key && touch.paths.some((path) => identicalSet.has(path))) {
      keys.add(touch.key)
    }
  }
  const wanted = new Set(pending)
  for (const touch of touches) {
    if (touch.key && keys.has(touch.key)) {
      for (const path of touch.paths) {
        if (wanted.has(path)) {
          landed.add(path)
        }
      }
    }
  }
  return landed
}
