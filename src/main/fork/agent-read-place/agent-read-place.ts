// BAD-1121 (FORK.md "Agent read place"): the workspace, working folder and bot of the agent
// `orca agent read` read, from the chat's own record (no open tab needed) or a terminal agent's
// places, so a reader can check the folder against paths it must never expose. BAD-1126: and the
// last turn this host's agent event feed saw it end.
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type {
  ForkAgentReadLastTurn,
  ForkAgentReadPlace
} from '../../../shared/fork/agent-read-place'
import { activeAgentEventFeed } from '../agent-events/agent-event-feed'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botGroupRoomOfSession } from '../../bots/groups/bot-group-runtime'
import type { ResolvedAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { agentConversationPlaces } from '../../runtime/agent-conversations/agent-conversation-list'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  forkChatWorkspace,
  forkLocalWorkspaceFolder
} from '../workspace-folder/workspace-folder-path'

const UNKNOWN: ForkAgentReadPlace = { workspace: null, cwd: null, bot: null }

type BotRow = Pick<Bot, 'id' | 'name' | 'folderWorkspaceId'>

export async function forkAgentReadPlace(
  runtime: OrcaRuntimeService,
  resolved: ResolvedAgentConversation
): Promise<ForkAgentReadPlace & ForkAgentReadLastTurn> {
  const lastTurn = activeAgentEventFeed()?.lastTurnOf(resolved.orcaSessionId) ?? null
  try {
    const place =
      resolved.kind === 'chat'
        ? chatPlace(runtime, resolved.record)
        : await terminalPlace(runtime, resolved)
    return { ...place, lastTurn }
  } catch {
    return { ...UNKNOWN, lastTurn }
  }
}

function chatPlace(
  runtime: OrcaRuntimeService,
  record: AgentSessionConversationView
): ForkAgentReadPlace {
  const { location, launchDirectory } = record
  const here = location.executionHostId === LOCAL_EXECUTION_HOST_ID
  const workspace = forkChatWorkspace(record)
  const path = workspace?.path ?? null
  const bots = botRows(runtime)
  return {
    workspace,
    // Chats run at their workspace root unless a launch folder was pinned.
    cwd: here ? (launchDirectory ?? path) : null,
    bot: roomMemberBot(runtime, bots, record.sessionId) ?? homeBot(bots, here, location.workspaceId)
  }
}

/** One workspace only when every open place of the agent is in the same one on this host. */
async function terminalPlace(
  runtime: OrcaRuntimeService,
  resolved: ResolvedAgentConversation
): Promise<ForkAgentReadPlace> {
  const places = await agentConversationPlaces(runtime, runtime.parts.sessions, resolved)
  const ids = new Set(places.map((place) => place.worktreeId))
  const local = places.every(
    (place) => place.hostId === undefined || place.hostId === LOCAL_EXECUTION_HOST_ID
  )
  const [id] = ids
  if (ids.size !== 1 || !id) {
    return UNKNOWN
  }
  return {
    workspace: { id, path: local ? forkLocalWorkspaceFolder(id) : null },
    // A terminal's shell can leave its start folder, so its folder is not known.
    cwd: null,
    bot: homeBot(botRows(runtime), local, id)
  }
}

function botRows(runtime: OrcaRuntimeService): readonly BotRow[] {
  return runtime.parts.bots.records.list()
}

function roomMemberBot(
  runtime: OrcaRuntimeService,
  bots: readonly BotRow[],
  sessionId: string
): ForkAgentReadPlace['bot'] {
  let room: ReturnType<typeof botGroupRoomOfSession>
  try {
    room = botGroupRoomOfSession(runtime, sessionId)
  } catch {
    // The room store could not be read: the workspace and folder are still known.
    return null
  }
  if (!room) {
    return null
  }
  const { botId } = room.member
  return { id: botId, name: bots.find((bot) => bot.id === botId)?.name ?? null }
}

function homeBot(
  bots: readonly BotRow[],
  here: boolean,
  workspaceId: string
): ForkAgentReadPlace['bot'] {
  // Bot homes listed here are this computer's own.
  const bot = here ? botOfHomeWorkspace(bots, workspaceId) : null
  return bot ? { id: bot.id, name: bot.name } : null
}
