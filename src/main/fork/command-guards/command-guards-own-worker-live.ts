// Command guards (FORK.md, BAD-1031): the worker facts of a bot's own removal, read from this
// runtime's orchestration records and, for a workspace on a paired server, from that server. Filled
// in once the runtime settles; each read fails closed (no facts, so the removal stays refused).
import type { ForkRuntimeParts } from '../runtime-parts'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  FORK_WORKER_CLEANUP_RUN_METHOD,
  type ForkWorkerCleanupRow
} from '../../../shared/fork/worker-archive'
import { parseForkWorkerCleanupResult } from '../../../shared/fork/worker-archive-parse'
import { workerArchiveReasonText } from '../../../shared/fork/worker-archive-text'
import { forkFiledAgentFolders, forkHoldsMovedAgent } from '../moved-agents/moved-agent-folders'
import { appLostWorkGit } from '../lost-work/lost-work-app-git'
import { readWorkerArchiveLanding } from '../worker-archive/worker-archive-git'
import { chatSessionOfPane } from '../worker-archive/worker-archive-pane'
import { makeBotOf, makeCreatorBotOf } from '../worker-archive/worker-archive-bot'
import { listWorkerWorkspaceRecords } from '../worker-archive/worker-archive-query'
import { listRemoteWorkerWorkspaces } from '../worker-archive/worker-archive-remote-bots'
import { readLocalBotHomes } from '../worker-archive/worker-archive-bot-homes-announce'
import type { OwnRemovalPsRow } from './command-guards-own-removal'
import {
  setForkOwnRemovalWorkerFacts,
  type OwnRemovalRemote,
  type OwnRemovalServerVerdict,
  type OwnRemovalServerWorkspace,
  type OwnRemovalWorkerFacts
} from './command-guards-own-worker-slot'

/** Each server call fits inside the hook's 6 s check. */
const SERVER_CALL_MS = 4_000
const FINISHED = new Set(['succeeded', 'failed'])
const commandGuardGit = appLostWorkGit('command-guard')

type FactsRuntime = ForkRuntimeParts<{
  orchestration: 'getOrchestrationDb' | 'callOrchestrationWorkerServer'
  bots: 'records'
}> &
  ForkRuntimeParts<{ workers: 'isWorkerAgentInTurn'; host: 'requireStore' }> &
  Parameters<typeof makeBotOf>[0]

export function ownIdleWorkerPanes(
  runtime: FactsRuntime,
  worktreeId: string,
  bot: string
): ReadonlySet<string> {
  const record = listWorkerWorkspaceRecords(runtime.parts.orchestration.getOrchestrationDb()).find(
    (entry) => entry.worktreeId === worktreeId
  )
  if (!record || makeBotOf(runtime)(record)?.name !== bot) {
    return new Set()
  }
  const panes = new Set<string>()
  for (const dispatch of record.dispatches) {
    if (
      dispatch.paneKey &&
      FINISHED.has(dispatch.state) &&
      !dispatch.keptOpen &&
      !dispatch.takenOver &&
      !runtime.parts.workers.isWorkerAgentInTurn({
        pane_key: dispatch.paneKey,
        terminal_handle: dispatch.terminalHandle ?? ''
      })
    ) {
      panes.add(dispatch.paneKey)
      // The chat may show in another tab by now: the session names it too.
      const session = chatSessionOfPane(dispatch.paneKey)
      if (session) {
        panes.add(`structured-agent-session-${session}`)
      }
    }
  }
  return panes
}

/** The server's own cleanup answer on one workspace, as a dry run, in the guard's terms. */
export function serverVerdictOf(row: ForkWorkerCleanupRow | undefined): OwnRemovalServerVerdict {
  if (!row) {
    return { removable: false, reason: 'it is not a finished worker workspace there' }
  }
  const parentBot =
    row.parentHome && row.botName
      ? { parentBot: row.botName }
      : row.botName && row.workerAgents
        ? { workerBot: row.botName, workerAgents: row.workerAgents }
        : {}
  if (row.outcome === 'remove') {
    return {
      removable: true,
      ...(row.leftoverFiles ? { leftoverFiles: row.leftoverFiles } : {}),
      ...parentBot
    }
  }
  return {
    ...parentBot,
    removable: false,
    reason: row.reason ? workerArchiveReasonText(row.reason, row) : 'its worker cleanup keeps it'
  }
}

/** `worktree.show` on the server; a reply without an id and a path is refused. */
const ShowAnswer = lazyZodSchema(() =>
  z.object({
    worktree: z.object({
      id: z.string(),
      path: z.string(),
      branch: z.string().nullable().optional(),
      isMainWorktree: z.boolean().optional()
    })
  })
)

/** `worktree.ps` on the server: only the workspace id and its agents are read. */
const PsAnswer = lazyZodSchema(() =>
  z.object({
    worktrees: z.array(
      z.object({
        worktreeId: z.string(),
        // A row whose agents cannot be read keeps one busy agent.
        agents: z
          .array(
            z
              .object({
                paneKey: z.string().optional().catch(undefined),
                address: z.string().optional().catch(undefined),
                state: z.string().optional().catch(undefined)
              })
              // An agent that cannot be read has no state, so it counts as busy.
              .catch({})
          )
          .catch([{}])
      })
    )
  })
)

function readWorkspace(value: unknown): OwnRemovalServerWorkspace {
  const { worktree } = ShowAnswer.parse(value)
  return {
    id: worktree.id,
    path: worktree.path,
    branch: worktree.branch ?? '',
    isMainWorktree: worktree.isMainWorktree === true
  }
}

function readPsRows(value: unknown): OwnRemovalPsRow[] {
  return PsAnswer.parse(value).worktrees
}

type ListEnvironments = () => Promise<readonly { id: string; name: string }[]>

const pairedEnvironments: ListEnvironments = () =>
  listEnvironments(getAppEnvironment().getPath('userData'))

export function ownRemovalRemote(
  runtime: FactsRuntime,
  environments: ListEnvironments = pairedEnvironments
): OwnRemovalRemote {
  const call = (environmentId: string, method: string, params: unknown) =>
    runtime.parts.orchestration.callOrchestrationWorkerServer(
      environmentId,
      method,
      params,
      SERVER_CALL_MS
    )
  return {
    environment: async (selector) => {
      const all = await environments()
      const byId = all.filter((entry) => entry.id === selector)
      const needle = selector.trim().toLowerCase()
      const found = byId.length > 0 ? byId : all.filter((e) => e.name.toLowerCase() === needle)
      return found.length === 1 ? { id: found[0].id, name: found[0].name } : null
    },
    resolveWorktree: async (environmentId, selector) =>
      readWorkspace(await call(environmentId, 'worktree.show', { worktree: selector })),
    psRows: async (environmentId, worktreeId) =>
      readPsRows(await call(environmentId, 'worktree.ps', { limit: 10_000 })).filter(
        (row) => row.worktreeId === worktreeId
      ),
    ownWorkers: (environmentId, worktreeId, bot) => {
      const creatorBot = makeCreatorBotOf(runtime)
      const mine = listRemoteWorkerWorkspaces(
        runtime.parts.orchestration.getOrchestrationDb()
      ).filter(
        (entry) =>
          entry.environmentId === environmentId &&
          entry.worktreeId === worktreeId &&
          creatorBot({ sessionId: entry.creatorSessionId, paneKey: entry.creatorPaneKey })?.name ===
            bot
      )
      return {
        owned: mine.length > 0,
        finishedHandles: new Set(
          mine.flatMap((entry) =>
            entry.terminalHandle && entry.state && FINISHED.has(entry.state)
              ? [entry.terminalHandle]
              : []
          )
        )
      }
    },
    verdict: async (environmentId, worktreeId) => {
      const botHomes = await readLocalBotHomes(runtime)
      const result = parseForkWorkerCleanupResult(
        await call(environmentId, FORK_WORKER_CLEANUP_RUN_METHOD, {
          dryRun: true,
          only: [worktreeId],
          ...(botHomes ? { botHomes } : {})
        })
      )
      return result
        ? serverVerdictOf(result.rows.find((row) => row.worktreeId === worktreeId))
        : null
    }
  }
}

/** Offline and inside the guard's wait: no gh, no fetch. */
async function localLeftoversOf(path: string): Promise<number> {
  try {
    const landing = await readWorkerArchiveLanding(
      commandGuardGit,
      path,
      undefined,
      AbortSignal.timeout(SERVER_CALL_MS),
      { gh: null }
    )
    return landing.dirtyFiles === 0 ? (landing.leftoverFiles ?? 0) : 0
  } catch {
    return 0
  }
}

export function forkOwnRemovalWorkerFactsOf(
  runtime: FactsRuntime,
  environments: ListEnvironments = pairedEnvironments
): OwnRemovalWorkerFacts {
  return {
    ownIdleWorkerPanes: (worktreeId, bot) => {
      try {
        return ownIdleWorkerPanes(runtime, worktreeId, bot)
      } catch {
        return new Set()
      }
    },
    remote: ownRemovalRemote(runtime, environments),
    holdsMovedAgent: (worktreeId) =>
      forkHoldsMovedAgent(worktreeId, forkFiledAgentFolders(runtime.parts.host.requireStore())),
    localLeftovers: localLeftoversOf
  }
}

/** Hook (runtime settle): a bot's own removal reads its workers from this runtime. */
export function installForkOwnRemovalWorkerFacts(runtime: FactsRuntime): void {
  setForkOwnRemovalWorkerFacts(forkOwnRemovalWorkerFactsOf(runtime))
}
