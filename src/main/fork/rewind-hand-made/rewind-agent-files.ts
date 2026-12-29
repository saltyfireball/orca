// BAD-2233 (FORK.md "Turn checkpoints"): the files a chat's journal shows its agent wrote since a
// message. Only a finished edit call counts: a refused or failed one changed nothing, and a shell
// command does not say which files it made.
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { companionDiffCallIdForItemId } from '#shared/native-chat/tools/native-chat-companion-diff'
import { editFilesFromToolPair } from '#shared/native-chat/tools/native-chat-edit-normalize'
import { isNativeChatFileCountPath } from '#shared/native-chat/tools/native-chat-edit-patch-files'
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'

/** Tools whose input names the one file they write. */
const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'str_replace', 'NotebookEdit'])
/** What the edit reader calls a file it has no name for. */
const UNNAMED = 'file'

/** A call's input past the journal's limit is kept as the head of its JSON. */
const CUT_INPUT_PATH = /^\{"file_path":("(?:[^"\\]|\\.)*")/

/** One finished edit, in journal order. `gone`: the agent deleted the file or moved it away. */
export type ForkAgentFileChange = { path: string; gone?: boolean }
type Change = ForkAgentFileChange

function field(input: unknown, name: string): string | null {
  const value: unknown =
    typeof input === 'object' && input !== null
      ? Object.getOwnPropertyDescriptor(input, name)?.value
      : undefined
  return typeof value === 'string' && value.length > 0 ? value : null
}

function writtenFile(input: unknown): string | null {
  const named = field(input, 'file_path') ?? field(input, 'notebook_path') ?? field(input, 'path')
  const cut = named === null ? CUT_INPUT_PATH.exec(field(input, 'head') ?? '')?.[1] : undefined
  return cut ? String(JSON.parse(cut)) : named
}

function editedFiles(pair: Parameters<typeof editFilesFromToolPair>[0]): Change[] {
  return (editFilesFromToolPair(pair) ?? []).flatMap((file) =>
    file.path === UNNAMED
      ? []
      : [
          ...(file.oldPath ? [{ path: file.oldPath, gone: true }] : []),
          { path: file.path, gone: file.changeKind === 'deleted' }
        ]
  )
}

const isAbsolute = (path: string) => /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path)

function changesOf(body: AgentJournalItemBody): Change[] {
  if (body.kind === 'diff') {
    const named = (body.paths ?? [body.path]).filter((path) => !isNativeChatFileCountPath(path))
    return [
      ...named.map((path) => ({ path })),
      ...editedFiles({
        name: 'Diff',
        input: { path: body.path, ...(body.paths ? { paths: body.paths } : {}) },
        state: 'completed',
        result: { output: body.patch.head }
      })
    ]
  }
  if (body.kind !== 'tool-call' || body.state !== 'completed') {
    return []
  }
  if (FILE_TOOLS.has(body.name)) {
    const path = body.editPatch?.filePath ?? writtenFile(body.input)
    return path ? [{ path }] : []
  }
  const changes = editedFiles({
    name: body.name,
    input: body.input,
    state: 'completed',
    result: { output: body.output?.head }
  })
  // A patch in a shell command is relative to wherever that command ran.
  return body.name === 'apply_patch' ? changes : changes.filter(({ path }) => isAbsolute(path))
}

/** The files the agent changed after `itemId`, spelled as it gave them, oldest change first. */
export async function forkAgentFilesSince(
  reads: Pick<AgentSessionJournalReads, 'canonicalItemId' | 'item' | 'visitItems'>,
  itemId: string,
  signal?: AbortSignal
): Promise<ForkAgentFileChange[]> {
  const since = (await reads.item(await reads.canonicalItemId(itemId)))?.sequence
  if (since === undefined) {
    return []
  }
  const found: { changes: Change[]; call: string | null }[] = []
  const finished = new Set<string>()
  await reads.visitItems(
    { kinds: ['tool-call', 'diff'], ...(signal ? { signal } : {}) },
    (id, sequence, body) => {
      if (sequence <= since) {
        return
      }
      if (body.kind === 'tool-call' && body.state === 'completed' && body.callId) {
        finished.add(body.callId)
      }
      const call = body.kind === 'diff' ? companionDiffCallIdForItemId(id) : null
      // Other agents show a diff while they still ask for it; only Codex journals one once it is done.
      if (body.kind === 'diff' && !call && parseAgentJournalItemKey(id)?.provider !== 'codex') {
        return
      }
      found.push({ changes: changesOf(body), call })
    }
  )
  return found.flatMap(({ changes, call }) => (call === null || finished.has(call) ? changes : []))
}
