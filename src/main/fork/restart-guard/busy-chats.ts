// Which native chats a quit or restart would cut off: the provider child dies with the app (FORK.md).
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getWorktreePathBasenameFromId } from '../../../shared/worktree/id'
import type { RestartGuardKind } from './restart-guard-machine'

export type BusyChatActivity =
  | { kind: 'turn'; toolName?: string }
  | { kind: 'question' }
  | { kind: 'children'; subagents: number; commands: number }

export type BusyChat = {
  sessionId: string
  name: string
  workspace: string
  activity: BusyChatActivity
  /** BAD-1136: an agent in a terminal pane, not a native chat. */
  terminal?: true
}

const LIVE_STATES = new Set(['working', 'monitoring', 'waiting', 'blocked'])
const NAME_MAX = 60

function countRunningChildren(
  summary: AgentSessionStatusSummary
): { subagents: number; commands: number } | null {
  let subagents = 0
  let commands = 0
  const add = (kind: string): void => {
    if (kind === 'command' || kind === 'monitor') {
      commands++
    } else {
      subagents++
    }
  }
  if (summary.children) {
    for (const child of summary.children) {
      if (child.membership === 'live' && LIVE_STATES.has(child.state)) {
        add(child.kind)
      }
    }
  } else {
    for (const task of summary.backgroundTasks ?? []) {
      // A task without a state comes from an older host that cannot say it is running.
      if (task.state !== undefined && LIVE_STATES.has(task.state)) {
        add(task.kind)
      }
    }
  }
  return subagents + commands > 0 ? { subagents, commands } : null
}

function chatName(summary: AgentSessionStatusSummary): string {
  const named = summary.conversationName?.trim()
  if (named) {
    return named
  }
  const prompt = summary.latestPrompt.replace(/\s+/g, ' ').trim()
  if (!prompt) {
    return ''
  }
  return prompt.length > NAME_MAX ? `${prompt.slice(0, NAME_MAX - 3)}...` : prompt
}

/** A chat is busy only while this app owns its provider child and that child has work in flight. */
export function readBusyChat(summary: AgentSessionStatusSummary): BusyChat | null {
  if (summary.hostExecutionOwned !== true) {
    return null
  }
  let activity: BusyChatActivity | null = null
  if (summary.status === 'working') {
    activity = { kind: 'turn', ...(summary.toolName ? { toolName: summary.toolName } : {}) }
  } else if (summary.status === 'attention') {
    activity = { kind: 'question' }
  } else {
    const children = countRunningChildren(summary)
    activity = children ? { kind: 'children', ...children } : null
  }
  if (!activity) {
    return null
  }
  return {
    sessionId: summary.sessionId,
    name: chatName(summary),
    workspace: getWorktreePathBasenameFromId(summary.workspaceId) ?? '',
    activity
  }
}

/**
 * `survives` (SLRM-1394) says a Claude chat's provider would carry on under its chat-survive
 * broker through the quit; such a chat loses nothing and is not busy. Codex chats always count.
 */
export function listBusyChats(
  summaries: readonly (AgentSessionStatusSummary | undefined)[],
  survives: (sessionId: string) => boolean = () => false
): BusyChat[] {
  const busy: BusyChat[] = []
  for (const summary of summaries) {
    const carriesOn = summary?.agent === 'claude' && survives(summary.sessionId)
    const chat = summary && !carriesOn ? readBusyChat(summary) : null
    if (chat) {
      busy.push(chat)
    }
  }
  return busy
}

/**
 * BAD-1057: an update install counts a chat mid-turn busy even when chat survive would carry its
 * provider over. The survivor keeps its turn, but a tool call waiting on its hook at the quit
 * is not run (Claude Code answers it "hook error"), so the install asks or waits as the user
 * expects. A plain quit or restart still lets surviving chats through.
 *
 * BAD-1227: `relayKeeps` says upstream's provider relay hands the chat's agent to the terminal
 * daemon at quit (upstream's own keep-or-stop rule, which stops a chat with app-bound grants), so
 * it carries on as a chat-survive chat does. A quit or restart lets it through; an update install
 * lets it through too, except a Claude chat, for the hook call above.
 */
export function listBusyChatsFor(
  kind: RestartGuardKind,
  summaries: readonly (AgentSessionStatusSummary | undefined)[],
  survives: (sessionId: string) => boolean,
  relayKeeps: (sessionId: string) => boolean = () => false
): BusyChat[] {
  const update = kind === 'update'
  const kept = summaries.filter(
    (summary) =>
      summary === undefined ||
      (update && summary.agent === 'claude') ||
      !relayKeeps(summary.sessionId)
  )
  return listBusyChats(kept, update ? () => false : survives)
}

type TerminalAgentRow = Pick<
  AgentStatusIpcPayload,
  | 'paneKey'
  | 'state'
  | 'prompt'
  | 'agentType'
  | 'toolName'
  | 'worktreeId'
  | 'connectionId'
  | 'structuredHost'
  | 'paneSleep'
>

/**
 * BAD-1136: agents working in this host's terminal panes, for an update install. Native chats
 * come from the chat host (their status rows here are skipped) and a remote pane's agent runs on
 * its own host, which the install does not stop.
 */
export function listBusyTerminalAgents(rows: readonly TerminalAgentRow[]): BusyChat[] {
  const busy: BusyChat[] = []
  for (const row of rows) {
    if (
      row.state !== 'working' ||
      row.structuredHost !== undefined ||
      row.paneSleep ||
      (row.connectionId !== undefined && row.connectionId !== null)
    ) {
      continue
    }
    const prompt = row.prompt.replace(/\s+/g, ' ').trim()
    const named = prompt || row.agentType || ''
    busy.push({
      sessionId: `pane:${row.paneKey}`,
      name: named.length > NAME_MAX ? `${named.slice(0, NAME_MAX - 3)}...` : named,
      workspace: (row.worktreeId && getWorktreePathBasenameFromId(row.worktreeId)) || '',
      activity: { kind: 'turn', ...(row.toolName ? { toolName: row.toolName } : {}) },
      terminal: true
    })
  }
  return busy
}
