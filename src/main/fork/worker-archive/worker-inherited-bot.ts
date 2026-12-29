// Worker archive (FORK.md, BAD-1314): a worker started by a caller that is no bot's own chat (a
// terminal or chat in a bot's worker workspace running `orca best-of`, say) works for the bot that
// owns the caller's workspace: its home, a workspace under its home, or one its workers made. The
// start records that bot, so the workspace it makes is the bot's too, here and on a paired server.
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../shared/bot-types'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { makeCreatorBotOf } from './worker-archive-bot'
import { forkRecordedBotsOfWorktrees } from './worker-started-by-bot'

type InheritRuntime = Parameters<typeof makeCreatorBotOf>[0]
type Caller = { orcaSessionId?: string | null; paneKey?: string | null } | null | undefined

function nameOfBotId(bots: readonly Bot[], id: string | null | undefined): string | null {
  return (id ? bots.find((bot) => bot.id === id)?.name : undefined) ?? null
}

/** The bot that owns this workspace on this machine; null for none. */
export function forkBotOfCallerWorkspace(
  runtime: InheritRuntime,
  db: Pick<OrchestrationDb, 'db'> | null,
  worktreeId: string | null | undefined
): string | null {
  if (!worktreeId) {
    return null
  }
  try {
    const bots = runtime.parts.bots.records?.list() ?? []
    const home = bots.find(
      (bot) =>
        bot.folderWorkspaceId === worktreeId ||
        folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId
    )
    return (
      home?.name ??
      nameOfBotId(bots, runtime.parts.bots.botChatTreeIndex?.botOfWorktree?.(worktreeId)) ??
      forkRecordedBotsOfWorktrees(db, runtime.parts.host.requireStore?.())?.get(worktreeId) ??
      null
    )
  } catch {
    return null
  }
}

/**
 * The bot a worker start inherits from its caller's workspace, when the caller itself is no bot's
 * chat or pane (those are read from the Dispatch's creator as before) and the start named none.
 */
export function forkInheritedStartedByBot(
  runtime: InheritRuntime,
  db: Pick<OrchestrationDb, 'db'> | null,
  caller: Caller,
  callerWorktreeId: string | null | undefined
): string | undefined {
  try {
    const creator = caller
      ? makeCreatorBotOf(runtime)({
          sessionId: caller.orcaSessionId ?? null,
          paneKey: caller.paneKey ?? null
        })
      : null
    if (creator) {
      return undefined
    }
  } catch {
    // The creator cannot be read; the workspace below still names its bot.
  }
  return forkBotOfCallerWorkspace(runtime, db, callerWorktreeId) ?? undefined
}
