// CI fix loop limit (BAD-2098, FORK.md "Own pull request loop limit"): the folders a run's own chat
// made commits in, read from the shell calls its journal keeps. A bot's run works from the bot's home
// folder, so a worktree its chat made with git, or entered, is on no record of Orca's.
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HISTORY_MAX_LIMIT } from '../../../shared/agent-session/agent-session-wire'
import { findGitSubcommandIndex } from '../../../shared/git/commands/git-command-classification'
import {
  shellCode,
  shellSegments,
  withoutShellRedirections
} from '../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { withoutHeredocBodyLines } from '../../../shared/native-chat/tools/native-chat-shell-heredocs'
import { nativeChatToolCallScript } from '../../../shared/native-chat/tools/native-chat-tool-call-script'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

// A run's newest pages; past them the chat reads as not whole.
const MAX_PAGES = 10
// Not `pull`: a chat that only syncs a checkout made nothing there, and a person may commit in it.
const MAKES_COMMITS = new Set(['commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am'])
const LEADING_WORDS = /^(?:(?:\w+=\S*|env|time|nohup|timeout\s+\S+)\s+)+/u
const PATH_WORD = `"([^"$\`]+)"|'([^']+)'|([^\\s"'$\`]+)`
const CHANGES_FOLDER = /^(?:cd|pushd)(?:\s|$)/u
const FOLDER_OF_CD = new RegExp(`^(?:cd|pushd)\\s+(?:--\\s+)?(?:${PATH_WORD})\\s*$`, 'u')
const FOLDER_OF_GIT = new RegExp(`\\s-C\\s+(?:${PATH_WORD})(?=\\s)`, 'u')
// Claude Code's own words when it puts its shell back, and when it enters a worktree.
const SHELL_RESET = /Shell cwd was reset to (.+?)\s*$/mu
const ENTERED_WORKTREE = /worktree at (.+?) on branch /u

export type ChatCommitDirs = {
  dirs: Set<string>
  /** A commit was made in a folder the chat's words do not tell, or the chat was not read whole. */
  unknown: boolean
}

function pathFrom(base: string | null, path: string): string | null {
  return isAbsolute(path) ? resolve(path) : base === null ? null : resolve(base, path)
}

/** The folder a match names, from `base`; null when either cannot be told. */
function folderFrom(base: string | null, match: RegExpExecArray | null): string | null {
  const named = match?.[1] ?? match?.[2] ?? match?.[3]
  if (named === undefined) {
    return null
  }
  // Only an unquoted ~ is the home folder.
  const path = match?.[3] ? named.replace(/^~(?=$|\/)/u, () => homedir()) : named
  return pathFrom(base, path)
}

function stringField(input: unknown, keys: readonly string[]): string | null {
  if (typeof input !== 'object' || input === null) {
    return null
  }
  for (const [key, value] of Object.entries(input)) {
    if (keys.includes(key) && typeof value === 'string' && value) {
      return value
    }
  }
  return null
}

/** The folder a command makes a commit in: null when it cannot be told, undefined for no commit. */
function commitFolderOf(command: string, at: string | null): string | null | undefined {
  const words = shellCode(command).split(/\s+/u)
  const verb = words[0] === 'git' ? words[1 + findGitSubcommandIndex(words.slice(1))] : undefined
  if (!verb || !MAKES_COMMITS.has(verb)) {
    return undefined
  }
  const before = command.slice(0, command.search(new RegExp(`\\s${verb}(?=\\s|$)`, 'u')) + 1)
  return /\s-C\s/u.test(before) ? folderFrom(at, FOLDER_OF_GIT.exec(before)) : at
}

/** The folders these calls (oldest first) made commits in, for a chat whose shell began in `start`. */
export function commitDirsOf(
  items: readonly Pick<AgentJournalRenderItem, 'body'>[],
  start: string | null
): ChatCommitDirs {
  const found: ChatCommitDirs = { dirs: new Set(), unknown: false }
  let cwd = start
  for (const { body } of items) {
    if (body.kind !== 'tool-call') {
      continue
    }
    const output = body.output?.head ?? ''
    if (body.name === 'EnterWorktree' && body.state === 'completed') {
      const entered = stringField(body.input, ['path']) ?? ENTERED_WORKTREE.exec(output)?.[1]
      cwd = entered ? pathFrom(cwd, entered) : null
      continue
    }
    if (body.name === 'ExitWorktree' && body.state === 'completed') {
      cwd = start
      continue
    }
    const script = nativeChatToolCallScript(body.name, body.input)
    if (!script) {
      continue
    }
    // Codex names each call's folder; Claude's shell stays where the last call left it.
    const named = stringField(body.input, ['workdir', 'cwd'])
    let at = named ? pathFrom(cwd, named) : cwd
    // A subshell's cd ends with it.
    let outside: { at: string | null } | null = null
    for (const segment of shellSegments(withoutHeredocBodyLines(script))) {
      const text = segment.trim()
      if (text.startsWith('(')) {
        outside ??= { at }
      }
      const closes = outside !== null && text.endsWith(')')
      const command = text
        .replace(/^[({]\s*/u, '')
        .replace(closes ? /\s*\)$/u : /$^/u, '')
        .replace(LEADING_WORDS, '')
      if (CHANGES_FOLDER.test(command)) {
        const cd = withoutShellRedirections(command).trim()
        at = cd === 'cd' ? homedir() : folderFrom(at, FOLDER_OF_CD.exec(cd))
      } else {
        const made = commitFolderOf(command, at)
        if (made) {
          found.dirs.add(made)
        } else if (made === null) {
          found.unknown = true
        }
      }
      if (closes && outside) {
        at = outside.at
        outside = null
      }
    }
    const reset = SHELL_RESET.exec(output)?.[1]
    cwd = reset ? resolve(reset) : named ? cwd : at
  }
  return found
}

/** The folders the chat made commits in since `since`; its shell began in `home`. */
export async function readChatCommitDirs(
  host: Pick<StructuredAgentSessionHost, 'history' | 'historyItem'>,
  sessionId: string,
  since: number,
  home: string | null
): Promise<ChatCommitDirs> {
  const limit = AGENT_SESSION_HISTORY_MAX_LIMIT
  let { page } = await host.history({ sessionId, direction: 'tail', limit })
  let items = [...page.items]
  let whole = !page.hasOlder
  for (let read = 1; !whole && read < MAX_PAGES; read += 1) {
    if (items[0] && items[0].observedAt < since) {
      break
    }
    const cursor = page.window.nextCursor
    const older = await host.history({ sessionId, direction: 'before', cursor, limit })
    if (!older.ok) {
      break
    }
    page = older.page
    items = [...page.items, ...items]
    whole = !page.hasOlder
  }
  const earlier = !whole || items.some((item) => item.observedAt < since)
  const reached = whole || (items[0] !== undefined && items[0].observedAt < since)
  const calls: AgentJournalRenderItem[] = []
  for (const item of items) {
    if (item.observedAt >= since && item.body.kind === 'tool-call') {
      calls.push((item.shortened ? await host.historyItem(sessionId, item.itemId) : null) ?? item)
    }
  }
  const found = commitDirsOf(
    calls,
    // A chat with earlier turns may have left its shell anywhere.
    earlier ? null : home
  )
  return { dirs: found.dirs, unknown: found.unknown || !reached }
}
