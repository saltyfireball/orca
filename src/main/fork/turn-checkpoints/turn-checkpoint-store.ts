// BAD-678 (FORK.md "Turn checkpoints"): the checkpoint commits of a shadow store: read them back,
// make a new one from the working tree, and prune old ones.
import { join } from 'node:path'
import {
  FORK_TURN_CHECKPOINT_REF_PREFIX,
  type ForkTurnCheckpoint,
  type ForkTurnCheckpointFile,
  type ForkTurnCheckpointKind
} from '../../../shared/fork/turn-checkpoints'
import {
  EMPTY_TREE,
  MAX_PROMPT_CHARS,
  ensureShadow,
  inShadow,
  pathExists,
  stageWorkTree,
  type CheckpointGit,
  type CheckpointOrigin,
  type Meta,
  type Shadow,
  type StoredCheckpoint
} from './turn-checkpoint-shadow'
import { borrowProjectObjects, readyForGc, settleBorrowedObjects } from './turn-checkpoint-borrow'
import { dropIgnored, recordIgnored } from './turn-checkpoint-ignored'

function parseMeta(text: string): Meta | null {
  const start = text.indexOf('{')
  if (start === -1) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text.slice(start))
    if (typeof value !== 'object' || value === null) {
      return null
    }
    const meta = value as Partial<Meta>
    if (
      typeof meta.createdAt !== 'number' ||
      !['baseline', 'turn', 'pre-restore', 'restore'].includes(String(meta.kind))
    ) {
      return null
    }
    return {
      kind: meta.kind as ForkTurnCheckpointKind,
      createdAt: meta.createdAt,
      files: typeof meta.files === 'number' ? meta.files : 0,
      prev: typeof meta.prev === 'string' ? meta.prev : null,
      head: typeof meta.head === 'string' ? meta.head : null,
      ...(typeof meta.sessionId === 'string' ? { sessionId: meta.sessionId } : {}),
      ...(typeof meta.agent === 'string' ? { agent: meta.agent } : {}),
      ...(typeof meta.prompt === 'string' ? { prompt: meta.prompt } : {}),
      ...(typeof meta.restoredFrom === 'string' ? { restoredFrom: meta.restoredFrom } : {}),
      ...(typeof meta.undoTo === 'string' ? { undoTo: meta.undoTo } : {}),
      ...(meta.unfinished === true ? { unfinished: true } : {})
    }
  } catch {
    return null
  }
}

/** Every checkpoint of the shadow store, oldest first. Empty when the store does not exist yet. */
export async function listCheckpoints(
  git: CheckpointGit,
  shadow: Shadow
): Promise<StoredCheckpoint[]> {
  if (!(await pathExists(join(shadow.gitDir, 'HEAD')))) {
    return []
  }
  const out = await inShadow(git, shadow, [
    'for-each-ref',
    '--sort=refname',
    '--format=%(refname)%1f%(objectname)%1f%(tree)%1f%(contents)%1e',
    FORK_TURN_CHECKPOINT_REF_PREFIX
  ])
  const result: StoredCheckpoint[] = []
  for (const record of out.split('\x1e')) {
    const [ref, commit, tree, contents] = record.replace(/^\n/, '').split('\x1f')
    if (!ref || !commit || !tree) {
      continue
    }
    const meta = parseMeta(contents ?? '')
    if (!meta) {
      continue
    }
    result.push({
      id: ref.slice(FORK_TURN_CHECKPOINT_REF_PREFIX.length),
      kind: meta.kind,
      createdAt: meta.createdAt,
      files: meta.files,
      sessionId: meta.sessionId ?? null,
      agent: meta.agent ?? null,
      prompt: meta.prompt ?? null,
      restoredFrom: meta.restoredFrom ?? null,
      undoTo: meta.undoTo ?? null,
      commit,
      tree,
      prev: meta.prev,
      head: meta.head,
      ...(meta.unfinished ? { unfinished: true } : {})
    })
  }
  return result
}

export function publicCheckpoint(checkpoint: StoredCheckpoint): ForkTurnCheckpoint {
  return {
    id: checkpoint.id,
    kind: checkpoint.kind,
    createdAt: checkpoint.createdAt,
    files: checkpoint.files,
    sessionId: checkpoint.sessionId,
    agent: checkpoint.agent,
    prompt: checkpoint.prompt,
    restoredFrom: checkpoint.restoredFrom,
    undoTo: checkpoint.undoTo
  }
}

/** Parses `diff-tree --raw -z --no-abbrev` output. */
function parseRaw(out: string): (ForkTurnCheckpointFile & { oldSha: string; newSha: string })[] {
  const tokens = out.split('\0')
  const files: (ForkTurnCheckpointFile & { oldSha: string; newSha: string })[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const header = tokens[index]
    if (!header?.startsWith(':')) {
      continue
    }
    const fields = header.slice(1).split(' ')
    const letter = fields[4]?.[0]
    const path = tokens[index + 1]
    index += 1
    if (!path || (letter !== 'A' && letter !== 'M' && letter !== 'D' && letter !== 'T')) {
      continue
    }
    files.push({ path, status: letter, oldSha: fields[2] ?? '', newSha: fields[3] ?? '' })
  }
  return files
}

export async function treeDiff(
  git: CheckpointGit,
  shadow: Shadow,
  from: string,
  to: string
): Promise<(ForkTurnCheckpointFile & { oldSha: string; newSha: string })[]> {
  return parseRaw(
    await inShadow(git, shadow, [
      'diff-tree',
      '-r',
      '-z',
      '--raw',
      '--no-renames',
      '--no-abbrev',
      from,
      to
    ])
  )
}

export async function projectHead(git: CheckpointGit, workTree: string): Promise<string | null> {
  try {
    const out = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: workTree })
    return out.trim() || null
  } catch {
    return null
  }
}

async function newRef(git: CheckpointGit, shadow: Shadow, now: number): Promise<string> {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const id = attempt === 0 ? String(now) : `${now}-${attempt}`
    const taken = await inShadow(git, shadow, [
      'rev-parse',
      '--verify',
      '--quiet',
      `${FORK_TURN_CHECKPOINT_REF_PREFIX}${id}`
    ]).catch(() => '')
    if (!taken.trim()) {
      return id
    }
  }
  throw new Error('Could not pick a free checkpoint name.')
}

export type CaptureOptions = {
  kind: ForkTurnCheckpointKind
  now: number
  maxFileBytes: number
  origin?: CheckpointOrigin
  /** Take no new checkpoint when the files equal the newest one's (the newest is returned). */
  dedupe: boolean
}

/**
 * Snapshots the working tree. With `dedupe`, resolves the newest checkpoint instead of making a
 * second one for the same files; `created` says which happened.
 */
export async function captureCheckpoint(
  git: CheckpointGit,
  shadow: Shadow,
  options: CaptureOptions
): Promise<{ checkpoint: StoredCheckpoint; created: boolean }> {
  await ensureShadow(git, shadow)
  const borrowed = await borrowProjectObjects(git, shadow)
  const result = await writeCheckpoint(git, shadow, options)
  if (borrowed) {
    // The checkpoint is written either way; an unsettled borrow keeps it readable until the next.
    await settleBorrowedObjects(git, shadow).catch((error: unknown) => {
      console.warn(`[fork-turn-checkpoints] Could not pack ${shadow.gitDir}; will retry`, error)
    })
  }
  return result
}

async function commitMeta(
  git: CheckpointGit,
  shadow: Shadow,
  tree: string,
  meta: Meta
): Promise<string> {
  const out = await inShadow(git, shadow, ['commit-tree', tree], {
    stdin: `orca checkpoint\n\n${JSON.stringify(meta)}\n`
  })
  return out.trim()
}

/** Notes a restore before it changes a file, so an undo finds it however it ends (BAD-2268). */
export async function beginRestore(
  git: CheckpointGit,
  shadow: Shadow,
  restore: { from: StoredCheckpoint; pre: StoredCheckpoint; now: number }
): Promise<string> {
  const { from, pre, now } = restore
  const commit = await commitMeta(git, shadow, pre.tree, {
    kind: 'restore',
    createdAt: now,
    files: 0,
    prev: pre.id,
    head: pre.head,
    restoredFrom: from.id,
    undoTo: pre.id,
    unfinished: true
  })
  const id = await newRef(git, shadow, now)
  await inShadow(git, shadow, ['update-ref', `${FORK_TURN_CHECKPOINT_REF_PREFIX}${id}`, commit])
  return id
}

export async function dropCheckpoint(
  git: CheckpointGit,
  shadow: Shadow,
  id: string
): Promise<void> {
  await inShadow(git, shadow, ['update-ref', '-d', `${FORK_TURN_CHECKPOINT_REF_PREFIX}${id}`])
  await dropIgnored(git, shadow, id)
}

async function writeCheckpoint(
  git: CheckpointGit,
  shadow: Shadow,
  options: CaptureOptions
): Promise<{ checkpoint: StoredCheckpoint; created: boolean }> {
  const tree = await stageWorkTree(git, shadow, options.maxFileBytes)
  const existing = await listCheckpoints(git, shadow)
  const tip = existing.findLast((item) => !item.unfinished) ?? null
  if (options.dedupe && tip && tip.tree === tree) {
    // The same files, but an ignored one may have come since (BAD-2157).
    await recordIgnored(git, shadow, tip.id)
    return { checkpoint: tip, created: false }
  }
  const files = (await treeDiff(git, shadow, tip?.tree ?? EMPTY_TREE, tree)).length
  const head = await projectHead(git, shadow.workTree)
  const origin = options.origin ?? {}
  const meta: Meta = {
    kind: options.kind,
    createdAt: options.now,
    files,
    prev: tip?.id ?? null,
    head,
    ...(origin.sessionId ? { sessionId: origin.sessionId } : {}),
    ...(origin.agent ? { agent: origin.agent } : {}),
    ...(origin.prompt ? { prompt: origin.prompt.slice(0, MAX_PROMPT_CHARS) } : {}),
    ...(origin.restoredFrom ? { restoredFrom: origin.restoredFrom } : {}),
    ...(origin.undoTo ? { undoTo: origin.undoTo } : {})
  }
  const commit = await commitMeta(git, shadow, tree, meta)
  const id = await newRef(git, shadow, options.now)
  await recordIgnored(git, shadow, id)
  await inShadow(git, shadow, ['update-ref', `${FORK_TURN_CHECKPOINT_REF_PREFIX}${id}`, commit])
  const checkpoint = (await listCheckpoints(git, shadow)).find((item) => item.id === id)
  if (!checkpoint) {
    throw new Error('The checkpoint was written but could not be read back.')
  }
  return { checkpoint, created: true }
}

/** The checkpoints past the count or age limit, never the newest. */
export function expiredCheckpoints<T extends { createdAt: number }>(
  all: T[],
  limits: { keep: number; retentionDays: number; now: number }
): T[] {
  const cutoff = limits.now - limits.retentionDays * 86_400_000
  return all.filter(
    (item, index) =>
      index < all.length - 1 && (index < all.length - limits.keep || item.createdAt < cutoff)
  )
}

/**
 * Deletes checkpoints past the count or age limit, never the newest. Returns how many. Their
 * objects stay until `packStore` (the sweep runs it), so a turn's end never waits on a gc.
 */
export async function pruneCheckpoints(
  git: CheckpointGit,
  shadow: Shadow,
  limits: { keep: number; retentionDays: number; now: number }
): Promise<number> {
  const doomed = expiredCheckpoints(await listCheckpoints(git, shadow), limits)
  for (const item of doomed) {
    await dropCheckpoint(git, shadow, item.id)
  }
  return doomed.length
}

/** Loose objects in the store: every `git add` writes them and nothing packs them but `packStore`. */
export async function looseObjectCount(git: CheckpointGit, shadow: Shadow): Promise<number> {
  const out = await inShadow(git, shadow, ['count-objects', '-v'])
  const match = /^count: (\d+)$/m.exec(out)
  return match ? Number(match[1]) : 0
}

/** Packs the store and drops objects no checkpoint reaches any more. */
export async function packStore(git: CheckpointGit, shadow: Shadow): Promise<void> {
  if (!(await readyForGc(shadow))) {
    return
  }
  await inShadow(git, shadow, ['gc', '--prune=now', '--quiet'])
}
