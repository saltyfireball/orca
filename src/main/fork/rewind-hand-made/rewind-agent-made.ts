// BAD-2233 (FORK.md "Turn checkpoints"): checks an agent's word that a file is new. Codex reports an
// overwrite as an added file too, so the snapshot taken before that turn decides.
import { runCheckpointGit } from '../../native-chat/checkpoints/git-checkpoint-env'
import type { ForkAgentFileChange } from './rewind-agent-files'
import { agentFileInChat } from './rewind-hand-made'

const LOOK_MS = 10_000

/** Marks each new or moved file that the snapshot before its turn already has. */
export async function forkCheckAgentMade(
  changes: readonly ForkAgentFileChange[],
  input: {
    cwd: string
    /** The real folder when `cwd` is a link; an agent may name files by either. */
    linkedFolder?: string | null
    wslDistro: string | null
    /** The snapshots of the messages after the one rewound to. */
    snapshots: readonly { ref: string; sequence: number }[]
    signal?: AbortSignal
  }
): Promise<ForkAgentFileChange[]> {
  const newestFirst = input.snapshots.toSorted((a, b) => b.sequence - a.sequence)
  const asked = changes.map((change) => {
    const ref =
      change.made || change.from
        ? newestFirst.find(({ sequence }) => sequence < (change.sequence ?? 0))?.ref
        : undefined
    const file =
      agentFileInChat(input.cwd, change.path) ??
      (input.linkedFolder ? agentFileInChat(input.linkedFolder, change.path) : null)
    return { change, ref, file: file && !file.includes('\n') ? file : null }
  })
  const refs = [...new Set(asked.flatMap(({ ref }) => (ref ? [ref] : [])))]
  if (refs.length === 0) {
    return [...changes]
  }
  const names = [
    ...refs.map((ref) => `${ref}^{tree}`),
    ...asked.flatMap(({ ref, file }) => (ref && file ? [`${ref}:./${file}`] : []))
  ]
  const { stdout } = await runCheckpointGit(
    {
      cwd: input.cwd,
      wslDistro: input.wslDistro,
      timeoutMs: LOOK_MS,
      ...(input.signal ? { signal: input.signal } : {})
    },
    ['cat-file', '--batch-check=%(objecttype)'],
    { stdin: `${names.join('\n')}\n` }
  )
  const answers = stdout.split('\n')
  const readable = new Set(refs.filter((_ref, index) => answers[index] === 'tree'))
  let next = refs.length
  return asked.map(({ change, ref, file }) => {
    if (!ref) {
      return change
    }
    const answer = file ? answers[next++] : undefined
    // A snapshot that cannot be read proves nothing.
    const isNew = readable.has(ref) && (answer === 'tree' || answer?.endsWith(' missing'))
    return isNew ? change : { ...change, existed: true }
  })
}
