// BAD-2233 (FORK.md "Turn checkpoints"): upstream's rewind puts every file back, a person's own too,
// and keeps no backup once it worked. Here a file is put back only if the chat's journal shows that
// its agent wrote it since the message, deleted only if it shows that the agent made it and that it still
// holds what the agent wrote, or either way if the person agreed to it by name.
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
import { holdsAgentText } from './rewind-agent-text'

const STAT_CONCURRENCY = 32

/** `text`: what the file holds after the agent's edits; null when not known. */
type AgentWritten = { made: boolean; text: string | null }

export type RewindHandMade = {
  /** The chat's folder as its agent knows it, which may be a link to the real one. */
  chatFolder: string
  agentFiles: readonly ForkAgentFileChange[]
  agreed: ReadonlySet<string>
  /** The agent's files that the window named; unset while the window is being made. */
  named?: ReadonlySet<string>
  /** What was left alone, by name: whether a rewind would have deleted it, and if it is the agent's. */
  found: Map<string, { deletes: boolean; own: boolean }>
  /** The agent's own files that a rewind deletes, by name. */
  removes: Set<string>
  /** Set by the project's own repository, before its submodules. */
  folder?: { root: string; written: ReadonlyMap<string, AgentWritten> }
}

export function rewindHandMade(
  chatFolder: string,
  agentFiles: readonly ForkAgentFileChange[],
  agreed: readonly string[] = [],
  named?: ReadonlySet<string>
): RewindHandMade {
  return {
    chatFolder,
    agentFiles,
    agreed: new Set(agreed),
    ...(named ? { named } : {}),
    found: new Map(),
    removes: new Set()
  }
}

/** Git inside WSL answers with Linux paths on a Windows host. */
const pathsOf = (folder: string) => (folder.startsWith('/') ? path.posix : path)

function fileKey(folder: string, file: string): string {
  const full = pathsOf(folder).resolve(folder, file)
  return process.platform === 'win32' && !folder.startsWith('/') ? full.toLowerCase() : full
}

/** A path the agent gave, from the chat's folder and with forward slashes; null outside it. */
export function agentFileInChat(chatFolder: string, file: string): string | null {
  const known = parseWslPath(chatFolder)?.linuxPath ?? chatFolder
  const paths = pathsOf(known)
  const inKnown = paths.relative(known, paths.resolve(known, file))
  const outside =
    inKnown === '..' || inKnown.startsWith(`..${paths.sep}`) || paths.isAbsolute(inKnown)
  return outside ? null : inKnown.split(paths.sep).join('/')
}

/** The files the agent wrote. One it moved is its own only if it made it. */
function agentWritten(handMade: RewindHandMade, root: string): Map<string, AgentWritten> {
  const keyOf = (file: string) => fileKey(root, agentFileInChat(handMade.chatFolder, file) ?? file)
  const written = new Map<string, AgentWritten>()
  for (const { path: file, gone, made, from, existed, text } of handMade.agentFiles) {
    const key = keyOf(file)
    if (gone) {
      written.delete(key)
      continue
    }
    const source = from ? keyOf(from) : key
    const before = written.get(source)
    if (from) {
      written.delete(source)
    }
    written.set(key, {
      made: from
        ? before?.made === true && !existed
        : (before?.made ?? (made === true && !existed)),
      text: text?.(before?.text ?? null) ?? null
    })
  }
  return written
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
    handMade.folder = { root, written: agentWritten(handMade, root) }
  }
  const { root, written } = handMade.folder
  const holds = async (relFromTop: string, text: string | null): Promise<boolean> => {
    const host = resolveContainedHostTarget(topLevel, relFromTop, wslDistro)?.hostPath
    return host && text !== null ? holdsAgentText(host, text).catch(() => false) : false
  }
  /** Whether the file stays; notes its name when it does. */
  const stays = async (relFromTop: string, deletes: boolean): Promise<boolean> => {
    const paths = pathsOf(topLevel)
    const full = paths.resolve(topLevel, relFromTop)
    const name = paths.relative(root, full).split(paths.sep).join('/')
    if (handMade.found.has(name)) {
      return true
    }
    if (handMade.agreed.has(name)) {
      return false
    }
    const wrote = written.get(fileKey(topLevel, relFromTop))
    const own =
      wrote !== undefined && (!deletes || (wrote.made && (await holds(relFromTop, wrote.text))))
    if (!own || (deletes && handMade.named?.has(name) === false)) {
      handMade.found.set(name, { deletes, own })
      return true
    }
    if (deletes) {
      handMade.removes.add(name)
    }
    return false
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
        return kind === 'none' || !(await stays(above, true))
      }
      slash = relFromTop.indexOf('/', slash + 1)
    }
    const kind = await kindOf(relFromTop)
    if (kind !== 'folder') {
      return kind === 'none' || !(await stays(relFromTop, false))
    }
    // A folder took the file's name, so all in it would go.
    const host = resolveContainedHostTarget(topLevel, relFromTop, wslDistro)
    const inside = host ? await filesBelow(host.hostPath).catch(() => null) : null
    if (inside === null) {
      return !(await stays(relFromTop, true))
    }
    const staying = await mapWithConcurrency(inside, STAT_CONCURRENCY, (file) =>
      stays(`${relFromTop}/${file}`, true)
    )
    return !staying.includes(true)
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
      const asked = files.filter((file) => !kept.has(file))
      const staying = await mapWithConcurrency(asked, STAT_CONCURRENCY, (file) =>
        stays(`${prefix}${file}`, true)
      )
      for (const [index, file] of asked.entries()) {
        if (staying[index]) {
          kept.add(file)
        }
      }
      return kept
    }
  }
}

/** The files found and the agent's own to delete, cut to what a person can be shown. */
export function rewindUnsureFiles({ found, removes }: RewindHandMade): ForkRewindUnsure {
  // The agent's own come first: a person was told that such files go.
  const files: ForkRewindUnsureFile[] = [...found]
    .toSorted(
      ([a, one], [b, two]) =>
        Number(two.own && two.deletes) - Number(one.own && one.deletes) ||
        Number(two.deletes) - Number(one.deletes) ||
        (a < b ? -1 : 1)
    )
    .map(([file, { deletes }]) => ({ path: file, deletes }))
  const more = files.length - FORK_REWIND_MAX_NAMES
  const made = [...removes].toSorted()
  const moreMade = made.length - FORK_REWIND_MAX_NAMES
  return {
    ...(files.length > 0 ? { filesUnsure: files.slice(0, FORK_REWIND_MAX_NAMES) } : {}),
    ...(more > 0 ? { filesUnsureMore: more } : {}),
    ...(made.length > 0 ? { filesAgentMade: made.slice(0, FORK_REWIND_MAX_NAMES) } : {}),
    ...(moreMade > 0 ? { filesAgentMadeMore: moreMade } : {})
  }
}
