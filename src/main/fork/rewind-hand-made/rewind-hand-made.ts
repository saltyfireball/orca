// BAD-2233 (FORK.md "Turn checkpoints"): upstream's rewind puts every file back, a person's own too,
// and keeps no backup once it worked. Here a file stays as it is unless the chat's journal shows
// that its agent wrote it since the message, or the person agreed to it by name.
import type { Dirent } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import {
  FORK_REWIND_MAX_NAMES,
  type ForkRewindUnsure,
  type ForkRewindUnsureFile
} from '#shared/fork/rewind-hand-made'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { FindOlderFiles } from '../../native-chat/checkpoints/git-checkpoint-clean-older-files'
import type { CheckpointGitTarget } from '../../native-chat/checkpoints/git-checkpoint-env'
import { resolveContainedHostTarget } from '../../native-chat/checkpoints/git-checkpoint-path-containment'
import type { SeededRestoreContext } from '../../native-chat/checkpoints/git-checkpoint-restore-context'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import type { ForkAgentFileChange } from './rewind-agent-files'

const STAT_CONCURRENCY = 32

export type RewindHandMade = {
  /** The chat's folder as its agent knows it, which may be a link to the real one. */
  chatFolder: string
  agentFiles: readonly ForkAgentFileChange[]
  agreed: ReadonlySet<string>
  /** What was left alone, by name: whether a rewind would have deleted it. */
  found: Map<string, boolean>
  /** Set by the project's own repository, before its submodules. */
  folder?: { root: string; made: ReadonlySet<string> }
}

export function rewindHandMade(
  chatFolder: string,
  agentFiles: readonly ForkAgentFileChange[],
  agreed: readonly string[] = []
): RewindHandMade {
  return { chatFolder, agentFiles, agreed: new Set(agreed), found: new Map() }
}

/** Git inside WSL answers with Linux paths on a Windows host. */
const pathsOf = (folder: string) => (folder.startsWith('/') ? path.posix : path)

function fileKey(folder: string, file: string): string {
  const full = pathsOf(folder).resolve(folder, file)
  return process.platform === 'win32' && !folder.startsWith('/') ? full.toLowerCase() : full
}

function agentFileKeys(handMade: RewindHandMade, root: string): Set<string> {
  const paths = pathsOf(root)
  const known = parseWslPath(handMade.chatFolder)?.linuxPath ?? handMade.chatFolder
  const made = new Set<string>()
  for (const { path: file, gone } of handMade.agentFiles) {
    const inKnown = paths.relative(known, paths.resolve(known, file))
    const outside = inKnown === '..' || inKnown.startsWith(`..${paths.sep}`)
    const key = fileKey(root, outside || paths.isAbsolute(inKnown) ? file : inKnown)
    if (gone) {
      made.delete(key)
    } else {
      made.add(key)
    }
  }
  return made
}

/** The files below `folder`, or null when it holds a repository, whose files are never listed. */
async function filesBelow(folder: string): Promise<string[] | null> {
  const files: string[] = []
  const pending = ['']
  for (let below = pending.pop(); below !== undefined; below = pending.pop()) {
    const entries: Dirent[] = await readdir(path.join(folder, below), { withFileTypes: true })
    for (const entry of entries) {
      const name = below ? `${below}/${entry.name}` : entry.name
      if (entry.name === '.git') {
        return null
      }
      if (entry.isDirectory()) {
        pending.push(name)
      } else {
        files.push(name)
      }
    }
  }
  return files
}

export type RewindHandMadeKeeper = {
  /** The entries that may be put back: not those with a file of unknown origin at or above them. */
  leaveOut: <T extends { relFromTop: string }>(entries: readonly T[]) => Promise<T[]>
  /** Adds such files to the ones a cleanup keeps. `prefix` leads from the top level to the names. */
  keepBesides: (find: FindOlderFiles | undefined, prefix: string) => FindOlderFiles
}

/** The keeper for one repository of the workspace; undefined where upstream's own rule holds. */
export function rewindHandMadeKeeper(
  target: CheckpointGitTarget,
  { topLevel, cwdPrefix, wslDistro }: SeededRestoreContext
): RewindHandMadeKeeper | undefined {
  const handMade = target.forkHandMade
  if (!handMade) {
    return undefined
  }
  if (!handMade.folder) {
    const root = pathsOf(topLevel).join(topLevel, cwdPrefix)
    handMade.folder = { root, made: agentFileKeys(handMade, root) }
  }
  const { root, made } = handMade.folder
  /** Whether the file stays; notes its name when it does. */
  const stays = (relFromTop: string, deletes: boolean): boolean => {
    const paths = pathsOf(topLevel)
    const full = paths.resolve(topLevel, relFromTop)
    const name = paths.relative(root, full).split(paths.sep).join('/')
    if (made.has(fileKey(topLevel, relFromTop)) || handMade.agreed.has(name)) {
      return false
    }
    handMade.found.set(name, deletes)
    return true
  }
  const kinds = new Map<string, Promise<'folder' | 'file' | 'none'>>()
  const kindOf = (relFromTop: string) => {
    let kind = kinds.get(relFromTop)
    if (!kind) {
      const host = resolveContainedHostTarget(topLevel, relFromTop, wslDistro)?.hostPath
      kind = host
        ? lstat(host).then(
            (stats) => (stats.isDirectory() ? 'folder' : 'file'),
            // What cannot be looked at may be the person's.
            (error: unknown) => (isDefinitiveAbsence(error) ? 'none' : 'file')
          )
        : Promise.resolve('none')
      kinds.set(relFromTop, kind)
    }
    return kind
  }
  const mayPutBack = async (relFromTop: string): Promise<boolean> => {
    // Putting a file back into a folder deletes a file or link that took the folder's name.
    for (let slash = relFromTop.indexOf('/'); slash !== -1;) {
      const above = relFromTop.slice(0, slash)
      const kind = await kindOf(above)
      if (kind !== 'folder') {
        return kind === 'none' || !stays(above, true)
      }
      slash = relFromTop.indexOf('/', slash + 1)
    }
    const kind = await kindOf(relFromTop)
    if (kind !== 'folder') {
      return kind === 'none' || !stays(relFromTop, false)
    }
    // A folder took the file's name, so all in it would go.
    const host = resolveContainedHostTarget(topLevel, relFromTop, wslDistro)
    const inside = host ? await filesBelow(host.hostPath).catch(() => null) : null
    if (inside === null) {
      return !stays(relFromTop, true)
    }
    return inside.filter((file) => stays(`${relFromTop}/${file}`, true)).length === 0
  }
  return {
    leaveOut: async (entries) => {
      const may = await mapWithConcurrency(entries, STAT_CONCURRENCY, (entry) =>
        mayPutBack(entry.relFromTop)
      )
      return entries.filter((_entry, index) => may[index])
    },
    keepBesides: (find, prefix) => async (files) => {
      const kept = new Set(await find?.(files))
      for (const file of files) {
        if (!kept.has(file) && stays(`${prefix}${file}`, true)) {
          kept.add(file)
        }
      }
      return kept
    }
  }
}

/** The files found, those to delete first, cut to what a person can be asked about. */
export function rewindUnsureFiles({ found }: RewindHandMade): ForkRewindUnsure {
  const files: ForkRewindUnsureFile[] = [...found]
    .map(([file, deletes]) => ({ path: file, deletes }))
    .toSorted((a, b) => Number(b.deletes) - Number(a.deletes) || (a.path < b.path ? -1 : 1))
  const more = files.length - FORK_REWIND_MAX_NAMES
  return files.length === 0
    ? {}
    : {
        filesUnsure: files.slice(0, FORK_REWIND_MAX_NAMES),
        ...(more > 0 ? { filesUnsureMore: more } : {})
      }
}
