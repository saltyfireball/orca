// BAD-2236 (FORK.md "Turn checkpoints"): what the snapshots of a chat's messages hold of the agent's
// files, by git's own names for the contents, so that no content is read.
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { runCheckpointGit } from '../../native-chat/checkpoints/git/git-checkpoint-env'
import { resolveContainedHostTarget } from '../../native-chat/checkpoints/git/git-checkpoint-path-containment'
import { pathsOf } from './rewind-hand-made'

const LOOK_MS = 10_000
const LIST_MAX_BUFFER = 64 * 1024 * 1024

export type AgentFileFolder = { cwd: string; wslDistro: string | null; signal?: AbortSignal }

/** The blob a snapshot has for a file; null when it has none, undefined when that cannot be read. */
export type SnapshotFile = string | null | undefined

/** The deepest folder at or above the file that is a repository of its own; '' is the chat's. */
function repositoryFinder({ cwd, wslDistro }: AgentFileFolder) {
  const known = new Map<string, Promise<boolean>>()
  const isRepository = (folder: string) => {
    let answer = known.get(folder)
    if (!answer) {
      const host = resolveContainedHostTarget(cwd, `${folder}/.git`, wslDistro)?.hostPath
      answer = host
        ? lstat(host).then(
            () => true,
            () => false
          )
        : Promise.resolve(false)
      known.set(folder, answer)
    }
    return answer
  }
  return async (file: string): Promise<string> => {
    for (let slash = file.lastIndexOf('/'); slash > 0; slash = file.lastIndexOf('/', slash - 1)) {
      const folder = file.slice(0, slash)
      if (await isRepository(folder)) {
        return folder
      }
    }
    return ''
  }
}

function snapshotFile(answer: string | undefined): SnapshotFile {
  const [, type, id] = /^(\w+) ([0-9a-f]{40,64})$/.exec(answer ?? '') ?? []
  if (type === 'blob') {
    return id
  }
  return type === 'tree' || answer?.endsWith(' missing') ? null : undefined
}

/** Looks up every file in every snapshot; `files` are relative to the chat's folder. */
export async function readSnapshotFiles(
  folder: AgentFileFolder,
  refs: readonly string[],
  files: readonly string[]
): Promise<(ref: string, file: string) => SnapshotFile> {
  const found = new Map<string, SnapshotFile>()
  const keyOf = (ref: string, file: string) => `${ref}\0${file}`
  const repositoryOf = repositoryFinder(folder)
  const byRepository = new Map<string, string[]>()
  for (const file of refs.length > 0 ? files : []) {
    if (!file.includes('\n') && !pathsOf(folder.cwd).isAbsolute(file)) {
      const repository = await repositoryOf(file)
      byRepository.set(repository, [...(byRepository.get(repository) ?? []), file])
    }
  }
  await Promise.all(
    [...byRepository].map(async ([repository, inside]) => {
      const below = repository ? repository.length + 1 : 0
      const names = refs.flatMap((ref) => [
        `${ref}^{tree}`,
        ...inside.map((file) => `${ref}:./${file.slice(below)}`)
      ])
      const { stdout } = await runCheckpointGit(
        {
          cwd: repository ? pathsOf(folder.cwd).join(folder.cwd, repository) : folder.cwd,
          wslDistro: folder.wslDistro,
          timeoutMs: LOOK_MS,
          ...(folder.signal ? { signal: folder.signal } : {})
        },
        ['cat-file', '--batch-check=%(objecttype) %(objectname)'],
        { stdin: `${names.join('\n')}\n`, maxBuffer: LIST_MAX_BUFFER }
      )
      const answers = stdout.split('\n')
      let next = 0
      for (const ref of refs) {
        const readable = answers[next++]?.startsWith('tree ')
        for (const file of inside) {
          const answer = snapshotFile(answers[next++])
          found.set(keyOf(ref, file), readable ? answer : undefined)
        }
      }
    })
  )
  return (ref, file) => found.get(keyOf(ref, file))
}

/** Whether a blob is this text; line ends and a last newline aside. */
export function isBlobOfText(blob: string, text: string): boolean {
  const unix = text.replaceAll('\r\n', '\n').replace(/\n$/, '')
  const windows = unix.replaceAll('\n', '\r\n')
  return [text, `${unix}\n`, unix, `${windows}\r\n`, windows].some((content) => {
    const bytes = Buffer.from(content)
    return (
      createHash(blob.length === 40 ? 'sha1' : 'sha256')
        .update(`blob ${bytes.byteLength}\0`)
        .update(bytes)
        .digest('hex') === blob
    )
  })
}
