// BAD-2236 (FORK.md "Turn checkpoints"): which files hold only what the agent's own edits put there.
// Its edits are replayed in order and checked at every step that shows what a file held: the snapshot
// before each turn, and the old rows an edit names. A file that ever differs stays unaccounted for,
// since the agent may have copied a person's text into its next version.
import type { ForkAgentFileChange } from './rewind-agent-files'
import { isBlobOfText, readSnapshotFiles, type AgentFileFolder } from './rewind-agent-snapshots'
import { agentFileInChat } from './rewind-hand-made'

/** A file the agent wrote and did not delete or move away since. */
export type ForkAgentFile = {
  /** From the chat's folder with forward slashes, or as the agent gave it when outside. */
  path: string
  /** What the agent's edits, and nothing else, made of a file it created; null for any other. */
  text: string | null
}

/** `blob`: the snapshot content last found to be `text`. */
type Replayed =
  | { made: false; gone: boolean }
  | { made: true; gone: boolean; text: string; blob?: string }

export async function forkReplayAgentFiles(
  changes: readonly ForkAgentFileChange[],
  input: AgentFileFolder & {
    /** The real folder when `cwd` is a link; an agent may name files by either. */
    linkedFolder?: string | null
    /** The snapshots of the messages after the one rewound to; `ref` is null for a failed one. */
    snapshots: readonly { ref: string | null; sequence: number }[]
  }
): Promise<ForkAgentFile[]> {
  const nameOf = (file: string) =>
    agentFileInChat(input.cwd, file) ??
    (input.linkedFolder ? agentFileInChat(input.linkedFolder, file) : null) ??
    file
  const keyOf = (name: string) =>
    process.platform === 'win32' && !input.cwd.startsWith('/') ? name.toLowerCase() : name
  const names = new Map<string, string>()
  const mayBeOwn = new Set<string>()
  const steps = changes.map((change) => {
    const key = keyOf(nameOf(change.path))
    names.set(key, nameOf(change.path))
    if (change.made || change.from) {
      mayBeOwn.add(key)
    }
    return { change, key, source: change.from ? keyOf(nameOf(change.from)) : key }
  })
  const snapshots = input.snapshots.toSorted((a, b) => a.sequence - b.sequence)
  const inSnapshot = await readSnapshotFiles(
    input,
    snapshots.flatMap(({ ref }) => ref ?? []),
    [...mayBeOwn].map((key) => names.get(key)!)
  )

  const files = new Map<string, Replayed>()
  /** Not there as far as is known, but the last snapshot could not tell. */
  const unseen = new Set<string>()
  const compare = (ref: string | null) => {
    for (const key of mayBeOwn) {
      const file = files.get(key)
      if (file && !file.made) {
        continue
      }
      const blob = ref === null ? undefined : inSnapshot(ref, names.get(key)!)
      if (file && !file.gone) {
        if (blob && (blob === file.blob || isBlobOfText(blob, file.text))) {
          file.blob = blob
        } else {
          files.set(key, { made: false, gone: false })
        }
      } else if (blob) {
        files.set(key, { made: false, gone: true })
      } else if (blob === null) {
        unseen.delete(key)
      } else {
        unseen.add(key)
      }
    }
  }
  const replay = ({ change, key, source }: (typeof steps)[number]) => {
    const before = files.get(source)
    const held = before?.made && !before.gone ? before.text : null
    if (change.gone) {
      const whole = held !== null && change.text?.(held) === ''
      files.set(key, whole ? { made: true, gone: true, text: '' } : { made: false, gone: true })
      return
    }
    if (source !== key) {
      files.set(source, held === null ? { made: false, gone: true } : { ...before!, gone: true })
    }
    const there = files.get(key)
    const free = !there || (there.made && there.gone)
    const isNew = free && !unseen.has(key)
    // An edit of a file already there goes by what it held; a new file has nothing before it.
    const own = source === key && !free ? held !== null : isNew && (held !== null || change.made)
    const text = own ? (change.text?.(held) ?? null) : null
    files.set(key, text === null ? { made: false, gone: false } : { made: true, gone: false, text })
  }
  let next = 0
  for (const step of steps) {
    for (; next < snapshots.length && snapshots[next].sequence < step.change.sequence; next += 1) {
      compare(snapshots[next].ref)
    }
    replay(step)
  }
  for (; next < snapshots.length; next += 1) {
    compare(snapshots[next].ref)
  }
  return [...files].flatMap(([key, file]) =>
    file.gone ? [] : [{ path: names.get(key)!, text: file.made ? file.text : null }]
  )
}
