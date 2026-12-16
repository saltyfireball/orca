// BAD-1877: an MCP server a chat's agent reports failed, waiting for a sign-in, or still starting
// after a grace time is named in one quiet line in that chat, which the same row revises when the
// set changes and clears when every one is back. `orca agent wait` and a worker's done report name
// the same servers. Fed by the agent's own reports: Claude's init frame, Codex's startup status
// notifications, and the /mcp panel's list of a running chat. Orca holds no turn for them.
import { randomUUID } from 'node:crypto'
import type { AgentJournalPlainStatusItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import {
  forkMcpDownSentence,
  forkMcpDownToolsLine,
  forkMcpNameList,
  type ForkMcpDownServer,
  type ForkMcpDownState
} from '../../../shared/fork/mcp-down'

type ServerState = ForkMcpDownState | 'up' | 'off'

/** A server still starting this long is named as one the chat may run without. */
export const FORK_MCP_STARTING_GRACE_MS = 15_000
const MAX_CHATS = 500
const MAX_SERVERS = 64
const MAX_NAME = 80

/** The open row: `shown` is each server it names as down now, with the state it says; `names`
 *  every server it named while open. */
type Line = {
  id: string
  text: string
  names: string[]
  shown: Map<string, ForkMcpDownState>
}
type Chat = {
  servers: Map<string, { state: ServerState; since: number }>
  timer?: ReturnType<typeof setTimeout>
  line?: Line
  writes: Promise<void>
}

type Writer = (
  sessionId: string,
  noteId: string,
  body: AgentJournalPlainStatusItem
) => Promise<void>

const PROCESS = randomUUID()
const chats = new Map<string, Chat>()
let episodes = 0
let now = (): number => Date.now()
const hostWriter: Writer = async (sessionId, noteId, body) => {
  const host = getStructuredAgentSessionHost()
  if (host) {
    await writeStructuredAgentSessionOrcaNote(host, sessionId, noteId, body)
  }
}
let writer = hostWriter

const STATE_OF: Record<string, ServerState> = {
  // Claude's McpServerStatus and the /mcp panel's rows.
  connected: 'up',
  failed: 'failed',
  'needs-auth': 'needs-auth',
  pending: 'starting',
  disabled: 'off',
  'not-started': 'off',
  unreported: 'off',
  // Codex's mcpServer/startupStatus/updated.
  ready: 'up',
  starting: 'starting',
  cancelled: 'failed'
}

/** Control, zero-width and direction characters: a server name is drawn in a chat row. */
function hidden(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

function cleanName(name: string): string {
  return [...name]
    .filter((char) => !hidden(char.codePointAt(0) ?? 0))
    .join('')
    .trim()
    .slice(0, MAX_NAME)
}

function chatOf(sessionId: string): Chat {
  let chat = chats.get(sessionId)
  if (!chat) {
    if (chats.size >= MAX_CHATS) {
      const oldest = chats.keys().next().value
      if (oldest !== undefined) {
        clearTimeout(chats.get(oldest)?.timer)
        chats.delete(oldest)
      }
    }
    chat = { servers: new Map(), writes: Promise.resolve() }
    chats.set(sessionId, chat)
  }
  return chat
}

/** One agent report. `whole`: the list is every server the agent has (Claude's init, the panel);
 *  otherwise it updates the servers it names (Codex reports one server per notification). */
export function forkMcpStatusSeen(
  sessionId: string,
  rows: readonly { name: unknown; status: unknown }[],
  whole: boolean
): void {
  const chat = chatOf(sessionId)
  const at = now()
  const next = whole ? new Map<string, { state: ServerState; since: number }>() : chat.servers
  for (const row of rows.slice(0, MAX_SERVERS)) {
    if (typeof row.name !== 'string' || typeof row.status !== 'string') {
      continue
    }
    const name = cleanName(row.name)
    const state = STATE_OF[row.status]
    if (!name || !state) {
      continue
    }
    const before = chat.servers.get(name)
    next.set(name, { state, since: before?.state === state ? before.since : at })
  }
  chat.servers = next
  if (chat.servers.size > MAX_SERVERS) {
    chat.servers = new Map([...chat.servers].slice(-MAX_SERVERS))
  }
  evaluate(sessionId, chat)
}

/** The servers this chat runs without now, by the agent's last report. */
export function forkMcpDownServers(sessionId: string | undefined): ForkMcpDownServer[] {
  const chat = sessionId ? chats.get(sessionId) : undefined
  return chat ? downOf(chat, now()) : []
}

/** A server is down when it failed or waits for a sign-in, or is still starting after the grace
 *  time. One the open row names that is starting again (Codex starts a thread's servers twice)
 *  keeps the state the row gives it: it was never up, so it is not back. */
function downOf(chat: Chat, at: number): ForkMcpDownServer[] {
  const down: ForkMcpDownServer[] = []
  for (const [name, { state, since }] of chat.servers) {
    const held = state === 'starting' ? chat.line?.shown.get(name) : undefined
    if (held) {
      down.push({ name, state: held })
    } else if (
      state === 'failed' ||
      state === 'needs-auth' ||
      (state === 'starting' && at - since >= FORK_MCP_STARTING_GRACE_MS)
    ) {
      down.push({ name, state })
    }
  }
  return down
}

function evaluate(sessionId: string, chat: Chat): void {
  const at = now()
  scheduleRecheck(sessionId, chat, at)
  const down = downOf(chat, at)
  if (down.length > 0) {
    const text = `${forkMcpDownSentence(down)} ${forkMcpDownToolsLine(down)} Open /mcp in this chat to sign in or reconnect.`
    const shown = new Map(down.map((server) => [server.name, server.state] as const))
    if (chat.line?.text === text) {
      chat.line.shown = shown
      return
    }
    // The row's closing words name every server it named while open.
    const names = [...new Set([...(chat.line?.names ?? []), ...down.map((server) => server.name)])]
    const line: Line = chat.line
      ? { ...chat.line, text, names, shown }
      : { id: `fork-mcp-down:${PROCESS}:${(episodes += 1)}`, text, names, shown }
    chat.line = line
    write(sessionId, chat, line.id, { kind: 'status', tone: 'warning', text })
    return
  }
  const open = chat.line
  // A server the row named that is starting again is not back yet: the row stays as it is.
  if (open && !open.names.some((name) => chat.servers.get(name)?.state === 'starting')) {
    chat.line = undefined
    write(sessionId, chat, open.id, { kind: 'status', text: closingText(chat, open.names) })
  }
}

/** Only a server that reports up is called back. One the agent no longer lists, or that is turned
 *  off, is named as such: it did not come back. None of them is starting here (see evaluate). */
function closingText(chat: Chat, names: readonly string[]): string {
  const back = names.filter((name) => chat.servers.get(name)?.state === 'up')
  const gone = names.filter((name) => chat.servers.get(name)?.state !== 'up')
  const parts: string[] = []
  if (back.length > 0) {
    parts.push(
      `MCP ${back.length === 1 ? 'server' : 'servers'} ${forkMcpNameList(back)} ${back.length === 1 ? 'is' : 'are'} back.`
    )
  }
  if (gone.length > 0) {
    parts.push(
      `MCP ${gone.length === 1 ? 'server' : 'servers'} ${forkMcpNameList(gone)} ${gone.length === 1 ? 'is' : 'are'} turned off or no longer listed in this chat.`
    )
  }
  return parts.join(' ')
}

/** A server still starting is looked at again when its grace time ends. */
function scheduleRecheck(sessionId: string, chat: Chat, at: number): void {
  clearTimeout(chat.timer)
  chat.timer = undefined
  let next: number | undefined
  for (const { state, since } of chat.servers.values()) {
    const due = since + FORK_MCP_STARTING_GRACE_MS
    if (state === 'starting' && due > at && (next === undefined || due < next)) {
      next = due
    }
  }
  if (next !== undefined) {
    chat.timer = setTimeout(() => {
      if (chats.get(sessionId) === chat) {
        evaluate(sessionId, chat)
      }
    }, next - at)
    chat.timer.unref?.()
  }
}

function write(sessionId: string, chat: Chat, noteId: string, body: AgentJournalPlainStatusItem) {
  // In order, so a revision never lands before the row it revises.
  chat.writes = chat.writes
    .then(() => writer(sessionId, noteId, body))
    .catch((error: unknown) => console.warn('[fork-mcp-down] Could not write the MCP line:', error))
}

export function setForkMcpDownForTests(
  options: { writer?: Writer; now?: () => number } | null
): void {
  for (const chat of chats.values()) {
    clearTimeout(chat.timer)
  }
  chats.clear()
  writer = options?.writer ?? hostWriter
  now = options?.now ?? (() => Date.now())
}

/** The settled writes of a chat, for tests. */
export function forkMcpDownWritten(sessionId: string): Promise<void> {
  return chats.get(sessionId)?.writes ?? Promise.resolve()
}
