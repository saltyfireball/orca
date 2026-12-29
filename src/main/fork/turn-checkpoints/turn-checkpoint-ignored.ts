// BAD-2157 (FORK.md "Turn checkpoints"): what a checkpoint left out. A file that was ignored, or over
// the size cap, when a checkpoint was taken is not in its tree, so once an agent changes .gitignore
// it reads as a file the turn added and a restore deleted it. Each checkpoint keeps the list of those
// paths and the exclude rules of that moment, under a ref of its own that goes with the checkpoint.
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { rm } from '../../filesystem/asar-transparent-fs'
import { inShadow, inTree, type CheckpointGit, type Shadow } from './turn-checkpoint-shadow'

const IGNORED_REF_PREFIX = 'refs/orca/checkpoint-ignored/'
/** Ignored in every rule check, so git's exit 1 means a failure and never "nothing matched". */
const ALWAYS_IGNORED = 'orca-always-ignored'
/** Paths as arguments: under Windows' 32,767 characters at its longest usual path (260). */
const FOLDERS_PER_CALL = 100

type IgnoredRecord = {
  /** Files, and folders ending in a slash that are ignored whole. */
  paths: string[]
  /** The store's info/exclude: the project's own, the built-in folders and the files over the cap. */
  excludes: string
}

const splitNul = (out: string): string[] => out.split('\0').filter((path) => path.length > 0)

async function listIgnored(git: CheckpointGit, shadow: Shadow): Promise<string[]> {
  const list = (args: string[], stdin?: string) =>
    inTree(git, shadow, args, stdin === undefined ? {} : { stdin }).then(splitNul)
  const ignored = ['ls-files', '-o', '-i', '--exclude-standard', '-z']
  const listed = await list([...ignored, '--directory'])
  const folders = listed.filter((path) => path.endsWith('/'))
  if (folders.length === 0) {
    return listed
  }
  // Git also folds a folder that only happens to hold ignored files; a new file there is not ignored.
  // Exit 1 means none of them is ignored whole.
  const whole = new Set(
    await list(['check-ignore', '--no-index', '-z', '--stdin'], `${folders.join('\0')}\0`).catch(
      () => []
    )
  )
  const partly = folders.filter((path) => !whole.has(path))
  const inside: string[] = []
  for (let index = 0; index < partly.length; index += FOLDERS_PER_CALL) {
    const some = partly.slice(index, index + FOLDERS_PER_CALL).map((path) => `:(literal)${path}`)
    for (const path of await list([...ignored, '--', ...some])) {
      inside.push(path)
    }
  }
  return [...listed.filter((path) => !path.endsWith('/') || whole.has(path)), ...inside]
}

/** Saves what the working tree ignores now for checkpoint `id`, replacing an earlier list of it. */
export async function recordIgnored(git: CheckpointGit, shadow: Shadow, id: string): Promise<void> {
  const record: IgnoredRecord = {
    // The list can outgrow what git may print here. The rules below still guard those files, and a
    // failure would leave the turn with no checkpoint at all.
    paths: await listIgnored(git, shadow).catch((error: unknown) => {
      console.warn('[turn-checkpoints] could not list the ignored files:', error)
      return []
    }),
    excludes: await readFile(join(shadow.gitDir, 'info', 'exclude'), 'utf8')
  }
  const blob = await inShadow(git, shadow, ['hash-object', '-w', '--stdin'], {
    stdin: JSON.stringify(record)
  })
  await inShadow(git, shadow, ['update-ref', `${IGNORED_REF_PREFIX}${id}`, blob.trim()])
}

export async function dropIgnored(git: CheckpointGit, shadow: Shadow, id: string): Promise<void> {
  // A checkpoint made before the list has none to drop.
  await inShadow(git, shadow, ['update-ref', '-d', `${IGNORED_REF_PREFIX}${id}`]).catch(() => '')
}

async function readIgnored(
  git: CheckpointGit,
  shadow: Shadow,
  id: string
): Promise<IgnoredRecord | null> {
  const ref = `${IGNORED_REF_PREFIX}${id}`
  const known = await inShadow(git, shadow, ['for-each-ref', '--format=%(refname)', ref])
  if (known.trim() !== ref) {
    return null
  }
  // A list that cannot be read stops the restore: without it a secret could be deleted.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordIgnored above wrote it, in a store only Orca writes.
  return JSON.parse(await inShadow(git, shadow, ['cat-file', 'blob', ref])) as IgnoredRecord
}

function covers(paths: readonly string[]): (path: string) => boolean {
  const known = new Set(paths)
  return (path) => {
    if (known.has(path)) {
      return true
    }
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      if (known.has(path.slice(0, slash + 1))) {
        return true
      }
    }
    return false
  }
}

/** Whether the working tree ignored a path when checkpoint `id`, just taken, was made. */
export async function ignoredNow(
  git: CheckpointGit,
  shadow: Shadow,
  id: string
): Promise<(path: string) => boolean> {
  return covers((await readIgnored(git, shadow, id))?.paths ?? [])
}

/**
 * The paths of `candidates` checkpoint `id` left out: on its list, or ignored by its own rules (a
 * file made after it was taken). Call it with the checkpoint's tree in the store's index: its
 * .gitignore files are laid out in a scratch folder, since the ones on disk are the agent's.
 */
export async function leftOutOfCheckpoint(
  git: CheckpointGit,
  shadow: Shadow,
  id: string,
  candidates: readonly string[]
): Promise<Set<string>> {
  if (candidates.length === 0) {
    return new Set()
  }
  const record = await readIgnored(git, shadow, id)
  const listed = covers(record?.paths ?? [])
  const left = new Set(candidates.filter(listed))
  const rest = candidates.filter((path) => !left.has(path))
  if (rest.length === 0) {
    return left
  }
  const excludeFile = join(shadow.gitDir, 'info', 'exclude')
  const excludes = record?.excludes ?? (await readFile(excludeFile, 'utf8'))
  // Every capture writes this file again, the one after the restore included.
  await writeFile(excludeFile, `${excludes.trimEnd()}\n/${ALWAYS_IGNORED}\n`, { mode: 0o600 })
  const scratch = await mkdtemp(join(shadow.gitDir, 'orca-rules-'))
  try {
    const rules = await inTree(git, shadow, ['ls-files', '-z', '--', ':(top,glob)**/.gitignore'])
    if (rules.length > 0) {
      await inTree(git, shadow, ['checkout-index', `--prefix=${scratch}/`, '-z', '--stdin'], {
        stdin: rules
      })
    }
    const ignored = await inTree(
      git,
      { gitDir: shadow.gitDir, workTree: scratch },
      ['check-ignore', '--no-index', '-z', '--stdin'],
      { stdin: `${[ALWAYS_IGNORED, ...rest].join('\0')}\0` }
    )
    for (const path of splitNul(ignored)) {
      if (path !== ALWAYS_IGNORED) {
        left.add(path)
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  return left
}
