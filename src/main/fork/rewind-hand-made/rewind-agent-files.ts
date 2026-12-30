// BAD-2233 (FORK.md "Turn checkpoints"): the files a chat's journal shows its agent wrote since a
// message. Only a finished edit call counts: a refused or failed one changed nothing, and a shell
// command does not say which files it made.
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { companionDiffCallIdForItemId } from '#shared/native-chat/tools/native-chat-companion-diff'
import type { NativeChatEditPatch } from '#shared/native-chat/native-chat-types'
import { editFilesFromToolPair } from '#shared/native-chat/tools/native-chat-edit-normalize'
import { isNativeChatFileCountPath } from '#shared/native-chat/tools/native-chat-edit-patch-files'
import {
  agentPatched,
  agentRewrote,
  agentSwapped,
  type ForkAgentTextEdit
} from './rewind-agent-text'
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'

/** Tools whose input names the one file they write. */
const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'str_replace', 'NotebookEdit'])
/** What the edit reader calls a file it has no name for. */
const UNNAMED = 'file'

/** A call's input past the journal's limit is kept as the head of its JSON. */
const CUT_INPUT_PATH = /^\{"file_path":("(?:[^"\\]|\\.)*")/

/** What Claude's Write answers for a file that was not there; an overwrite is answered otherwise. */
const CREATED = /^\s*File created successfully/

/** One finished edit, in journal order. */
export type ForkAgentFileChange = {
  path: string
  /** The agent deleted the file. */
  gone?: boolean
  /** The agent's tool says that the file is new. */
  made?: boolean
  /** Where the agent moved the file from. */
  from?: string
  sequence: number
  /** What the edit made of the file's text; unset when the chat does not say. */
  text?: ForkAgentTextEdit
}
type Change = Omit<ForkAgentFileChange, 'sequence'>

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

function writtenText(
  input: unknown,
  editPatch: NativeChatEditPatch | undefined
): ForkAgentTextEdit | undefined {
  const [patch] =
    (editPatch?.hunks.length &&
      editFilesFromToolPair({ name: 'Edit', input, state: 'completed', result: { editPatch } })) ||
    []
  const patched = patch && agentPatched(patch)
  const call = isPlainRecord(input) ? input : {}
  const content = typeof call.content === 'string' ? call.content : field(input, 'file_text')
  if (content !== null) {
    return agentRewrote(content, patched)
  }
  const entries: unknown = Array.isArray(call.edits) ? call.edits : [input]
  if (!Array.isArray(entries)) {
    return undefined
  }
  const swaps = entries.map((entry: unknown) => ({
    from: field(entry, 'old_string') ?? '',
    to: field(entry, 'new_string') ?? '',
    all: isPlainRecord(entry) && entry.replace_all === true
  }))
  const swapped = agentSwapped(swaps)
  // Claude also finds a snippet that differs a little from the file; its patch has the file's own rows.
  return (before) => swapped(before) ?? patched?.(before) ?? null
}

function editedFiles(pair: Parameters<typeof editFilesFromToolPair>[0]): Change[] {
  return (editFilesFromToolPair(pair) ?? []).flatMap((file) =>
    file.path === UNNAMED
      ? []
      : [
          {
            path: file.path,
            ...(file.changeKind === 'deleted' ? { gone: true } : {}),
            ...(file.changeKind === 'added' ? { made: true } : {}),
            ...(file.oldPath ? { from: file.oldPath } : {}),
            text: agentPatched(file)
          }
        ]
  )
}

const isAbsolute = (path: string) => /^(?:[/\\]|[A-Za-z]:[/\\])/.test(path)

function changesOf(body: AgentJournalItemBody): Change[] {
  if (body.kind === 'diff') {
    const named = (body.paths ?? [body.path]).filter((path) => !isNativeChatFileCountPath(path))
    const edited = editedFiles({
      name: 'Diff',
      input: { path: body.path, ...(body.paths ? { paths: body.paths } : {}) },
      state: 'completed',
      result: { output: body.patch.head }
    })
    const told = new Set(edited.flatMap(({ path, from }) => [path, from]))
    return [...named.filter((path) => !told.has(path)).map((path) => ({ path })), ...edited]
  }
  if (body.kind !== 'tool-call' || body.state !== 'completed') {
    return []
  }
  if (FILE_TOOLS.has(body.name)) {
    const path = body.editPatch?.filePath ?? writtenFile(body.input)
    const made = CREATED.test(body.output?.head ?? '')
    return path
      ? [{ path, ...(made ? { made } : {}), text: writtenText(body.input, body.editPatch) }]
      : []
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
  const found: { changes: ForkAgentFileChange[]; call: string | null; own?: string }[] = []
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
      found.push({
        changes: changesOf(body).map((change) => ({ ...change, sequence })),
        call,
        ...(body.kind === 'tool-call' && body.callId ? { own: body.callId } : {})
      })
    }
  )
  const done = found.filter(({ call }) => call === null || finished.has(call))
  // Both rows of one edit tell of it: the call's counts when it says the file is new, else the diff's.
  const beside = new Set<string>()
  const madeByCall = new Set<string>()
  for (const { changes, call, own } of done) {
    for (const { path, made } of changes) {
      if (call !== null) {
        beside.add(`${call}\0${path}`)
      } else if (own && made) {
        madeByCall.add(`${own}\0${path}`)
      }
    }
  }
  return done.flatMap(({ changes, call, own }) =>
    changes.filter(({ path, made }) =>
      call === null ? made || !beside.has(`${own}\0${path}`) : !madeByCall.has(`${call}\0${path}`)
    )
  )
}
