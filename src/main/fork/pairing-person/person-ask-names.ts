// BAD-1746 (FORK.md "Person-approval questions say who, what and why"): the names a person question
// shows: a chat by its bot and title, a terminal by its title and workspace. Each lookup reads this
// host's records only and gives null when it names nothing here; the question then falls back to the
// agent marker or the raw id.
import { basename } from 'node:path'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { PERSON_ASK_HIDDEN_CHARACTERS } from '../../../shared/fork/pairing-person-ask-text'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import type { GateContext } from './pairing-person-gate'

type NamesRuntime = GateContext['runtime']

const NAME_MAX_LENGTH = 80

function shown(text: string | null | undefined): string | null {
  const plain = text?.replace(PERSON_ASK_HIDDEN_CHARACTERS, ' ').trim()
  if (!plain) {
    return null
  }
  return plain.length > NAME_MAX_LENGTH ? `${plain.slice(0, NAME_MAX_LENGTH - 3)}...` : plain
}

function botNameOf(runtime: NamesRuntime, workspaceId: string): string | null {
  try {
    return shown(botOfHomeWorkspace(runtime.parts.bots.records.list(), workspaceId)?.name)
  } catch {
    // A runtime with no bots yet names no bot.
    return null
  }
}

/** A chat on this host by its bot and title (`Fixer's chat "Parser cleanup"`, or `chat "..."`
 *  outside a bot's home); null when the id names no chat here. */
export async function forkChatLabel(runtime: NamesRuntime, id: string): Promise<string | null> {
  try {
    const resolved = await resolveAgentConversation(runtime.parts.host, id)
    if (resolved.kind !== 'chat') {
      return null
    }
    const title = shown(resolved.record.conversationName)
    const bot = botNameOf(runtime, resolved.record.location.workspaceId)
    if (bot) {
      return title ? `${bot}'s chat "${title}"` : `${bot}'s chat`
    }
    return title ? `chat "${title}"` : null
  } catch {
    return null
  }
}

async function terminalLabel(runtime: NamesRuntime, handle: string): Promise<string | null> {
  try {
    const terminal = await runtime.parts.queries.showTerminal(handle)
    const title = shown(terminal.paneTitle ?? terminal.title)
    const workspace = shown(terminal.worktreePath ? basename(terminal.worktreePath) : null)
    if (title && workspace) {
      return `the agent in terminal "${title}" (workspace ${workspace})`
    }
    return title || workspace ? `the agent in terminal "${title ?? workspace}"` : null
  } catch {
    return null
  }
}

/** Who asks, by name: the asking chat, else its terminal. A paired computer's session or terminal
 *  names one there, not here. */
export async function forkAskerLabel(
  ctx: GateContext,
  evidence: { agentSessionId?: string; terminalHandle?: string }
): Promise<string | null> {
  if (ctx.caller?.kind === 'paired-device') {
    return null
  }
  const chat = evidence.agentSessionId
    ? await forkChatLabel(ctx.runtime, evidence.agentSessionId)
    : null
  if (chat) {
    return `the agent of ${chat}`
  }
  return evidence.terminalHandle ? terminalLabel(ctx.runtime, evidence.terminalHandle) : null
}
