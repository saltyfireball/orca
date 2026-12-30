// BAD-2161 (FORK.md): a native chat's checkpoint and its rewind start no filter program that the
// checkout's own config names. Orca takes a checkpoint in the project's repository with git add and
// git status, which run filter.NAME.clean or .process on each changed file NAME covers, and both the
// program (.git/config) and the attribute are files an agent in the checkout can write.
// Turning the filter off is half of it: a file git finds unchanged keeps the blob the filter made
// (git-crypt's encrypted bytes), and a rewind would write that. So a capture reads every file under
// such a filter again as it is on disk, and the checkpoint records that it did.
// BAD-2199: nor does it run a hook, such as the reference-transaction one its ref would start; those
// the config names (Git 2.54) are off by name, since core.hooksPath does not reach them.
// A filter set up outside the checkout (git-lfs, a global nbstripout) runs as before, and git-lfs
// files keep upstream's own handling whoever set the filter up.
import { stat, utimes } from 'node:fs/promises'
import {
  GIT_CONFIG_SCOPED_LIST_ARGS,
  checkoutFilterNames,
  checkoutFilterOverrideArgs,
  configHookOffArgs
} from '#shared/fork/git-checkout-filters'
import { readCheckpointCommitMetadata } from '../../native-chat/checkpoints/git/git-checkpoint-commit-metadata'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from '../../native-chat/checkpoints/git/git-checkpoint-env'
import {
  disableLfsFilterConfigArgs,
  listLfsFilterNames,
  readFilterAttributeValues
} from '../../native-chat/checkpoints/git/git-checkpoint-lfs-filters'

const INDEX_LIST_MAX_BUFFER = 256 * 1024 * 1024

async function readCheckoutFilters(
  target: CheckpointGitTarget
): Promise<{ args: string[]; names: string[] }> {
  // Git before 2.26 has no --show-scope; its filters stay on, as in the other scoped probes.
  const { stdout } = await runCheckpointGit(
    { ...target, forkFilters: undefined },
    GIT_CONFIG_SCOPED_LIST_ARGS,
    { allowNonZeroExit: true }
  )
  const values = stdout.split('\0').filter((_, index) => index % 2 === 1)
  const lfs = new Set(listLfsFilterNames(values.join('\0')))
  return {
    args: [
      '-c',
      'core.hooksPath=/dev/null',
      ...configHookOffArgs(stdout),
      ...checkoutFilterOverrideArgs(stdout)
    ],
    names: checkoutFilterNames(stdout).filter((name) => !lfs.has(name))
  }
}

/**
 * The target for a capture, and for deleting its refs: each filter and hook the checkout sets
 * is off, and the filters' files are stored raw.
 */
export async function forkCaptureFiltersOff(
  target: CheckpointGitTarget
): Promise<CheckpointGitTarget> {
  const { args, names } = await readCheckoutFilters(target)
  return {
    ...target,
    forkFilters: { args: [...args, ...disableLfsFilterConfigArgs(names)], raw: names, guarded: [] }
  }
}

/**
 * The target for a rewind to `commitOid`: the checkout's filters are off, and so is each one the
 * checkpoint stored raw. A checkpoint from before this holds what the filter made of its files, so
 * those are left on disk as they are (`guarded`).
 */
export async function forkRestoreFiltersOff(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<CheckpointGitTarget> {
  const { args, names } = await readCheckoutFilters(target)
  const { rawFilters: raw } = await readCheckpointCommitMetadata(target, commitOid)
  return {
    ...target,
    forkFilters: {
      args: [...args, ...disableLfsFilterConfigArgs(raw ?? [])],
      raw: raw ?? [],
      guarded: raw === null ? names : []
    }
  }
}

/** Makes the capture's fresh index forget what it knew of each file stored raw, so git add reads it. */
export async function forkRereadRawFiles(input: {
  target: CheckpointGitTarget
  topLevel: string
  /** As this process reaches it; a WSL index has another path inside the distro. */
  indexPath: string
  env: NodeJS.ProcessEnv
}): Promise<void> {
  const { target, env } = input
  const raw = new Set(target.forkFilters?.raw)
  if (raw.size === 0) {
    return
  }
  const listed = await runCheckpointGit(
    target,
    [...CHECKPOINT_INDEX_CONFIG, 'ls-files', '--full-name', '-v', '-s', '-z', '--', '.'],
    { env, maxBuffer: INDEX_LIST_MAX_BUFFER }
  )
  const entries = new Map<string, string>()
  for (const record of listed.stdout.split('\0')) {
    // A normal entry of a file ("H 100644 <oid> 0<tab>path"); links and submodules have no filter.
    if (/^H 100(?:644|755) [0-9a-f]+ 0\t/u.test(record)) {
      entries.set(record.slice(record.indexOf('\t') + 1), record.slice(2))
    }
  }
  const paths = [...entries.keys()]
  const covered = new Set<string>()
  // The attributes on disk and the committed ones: the agent may have changed either.
  for (const cached of [true, false]) {
    for (const { filePath, value } of await readFilterAttributeValues(
      { ...target, cwd: input.topLevel },
      paths,
      { cached, env }
    )) {
      if (raw.has(value)) {
        covered.add(filePath)
      }
    }
  }
  if (covered.size === 0) {
    return
  }
  const before = await stat(input.indexPath)
  await runCheckpointGit(
    target,
    [...CHECKPOINT_INDEX_CONFIG, 'update-index', '-z', '--index-info'],
    { env, stdin: [...covered].map((path) => `${entries.get(path)}\0`).join('') }
  )
  // A newer index would make git trust the stat of files written since the seed's time.
  await utimes(input.indexPath, before.atime, before.mtime)
}
