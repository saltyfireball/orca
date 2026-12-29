// Idle recovery (FORK.md), item B: what the candidate list and the ending reader ask of this
// process. Everything is a read of state Orca already holds (the runtime's agent rows, the chat
// host's loaded sessions, the orchestration database), so tests pass a fake and nothing here
// starts a process. `liveIdleRecoveryHost` is the one wired to the running app.
import type { ForkRuntimeParts } from '../runtime-parts'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { SleeperOverlay } from '../../../shared/fork/sleepers'
import type { SleeperChatHostFact } from '../../../shared/fork/sleepers-ps-sources'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forkSleeperChatFacts } from '../sleepers/sleepers-host'
import { forkSleeperLifecycleOverlay } from '../sleepers/sleepers-lifecycle'
import { readIdleRecoveryDispatchRows, type IdleRecoveryDispatchRow } from './idle-recovery-roles'
import { readChatJournalTail } from '../chat-journal-tail'

export type IdleRecoveryPsWorktree = Pick<
  RuntimeWorktreePsSummary,
  'worktreeId' | 'displayName' | 'repo' | 'hostId' | 'path' | 'automationCreated'
> & {
  agents?: readonly RuntimeWorktreeAgentRow[]
}

/** What the chat host says of one loaded native chat. */
export type IdleRecoveryChatSummary = {
  launchDirectory: string | null
  /** A background task of the chat (a command, a monitor, a sub-agent) has not finished. */
  backgroundRunning: boolean
}

/** What the agent status store holds for one terminal agent pane. */
export type IdleRecoveryTerminalStatus = {
  prompt: string
  lastAssistantMessage: string | null
  /** The agent's own transcript file, when its hooks reported one. */
  transcriptPath: string | null
}

export type IdleRecoveryHost = {
  /** The same agent rows the Sleepers list is built from. */
  worktreePs: () => Promise<readonly IdleRecoveryPsWorktree[]>
  chatFacts: () => ReadonlyMap<string, SleeperChatHostFact>
  lifecycle: () => Pick<SleeperOverlay, 'stalled' | 'queued'>
  /** Null for a chat this host has not loaded. Never loads one. */
  chatSummary: (sessionId: string) => IdleRecoveryChatSummary | null
  /** BAD-2140: the folder a chat was launched in, from its record, so a sleeping chat has one too. */
  savedLaunchDirectory: (sessionId: string) => string | null
  /** The journal rows of a loaded chat, from memory; null for a chat that is not loaded. */
  chatJournal: (sessionId: string) => Promise<readonly AgentJournalRenderItem[] | null>
  terminalStatus: (paneKey: string) => Promise<IdleRecoveryTerminalStatus | null>
  /** Every dispatch with its two ends; empty when no orchestration has run on this host. */
  dispatchRows: () => Promise<readonly IdleRecoveryDispatchRow[]>
}

type IdleRecoveryRuntime = Pick<
  OrcaRuntimeService,
  'getExistingOrchestrationDb' | 'getAgentStatusSnapshotFn'
> &
  ForkRuntimeParts<{ overview: 'getWorktreePs' }>

let runtimeSlot: IdleRecoveryRuntime | null = null

/** Hands the sweep this process's runtime. Without it the sweep sees no worktrees. */
export function setIdleRecoveryRuntime(runtime: IdleRecoveryRuntime | null): void {
  runtimeSlot = runtime
}

// Why no fallback read of the start-up state: that module imports Electron, and this file is
// also bundled into the headless server. The service sets the slot before every sweep.
async function currentRuntime(): Promise<IdleRecoveryRuntime | null> {
  return runtimeSlot
}

// A task with no state (an older host) is unknown, and is not counted as running.
const BACKGROUND_RUNNING: readonly string[] = ['working', 'monitoring', 'waiting', 'blocked']

export function liveIdleRecoveryHost(): IdleRecoveryHost {
  return {
    worktreePs: async () => {
      const runtime = await currentRuntime()
      return runtime ? (await runtime.parts.overview.getWorktreePs()).worktrees : []
    },
    chatFacts: forkSleeperChatFacts,
    lifecycle: forkSleeperLifecycleOverlay,
    chatSummary: (sessionId) => {
      const host = getStructuredAgentSessionHost()
      if (!host || !host.loadedSessionIds().includes(sessionId)) {
        return null
      }
      const summary = host.readStatusSummary(sessionId)
      return {
        launchDirectory: summary?.launchDirectory ?? null,
        backgroundRunning: (summary?.backgroundTasks ?? []).some(
          (task) => task.state !== undefined && BACKGROUND_RUNNING.includes(task.state)
        )
      }
    },
    savedLaunchDirectory: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.launchDirectory ?? null,
    chatJournal: async (sessionId) => {
      const host = getStructuredAgentSessionHost()
      // A journal read loads the conversation, so only chats already in memory are read.
      if (!host || !host.loadedSessionIds().includes(sessionId)) {
        return null
      }
      return (await readChatJournalTail(host, sessionId)).items
    },
    terminalStatus: async (paneKey) => {
      const runtime = await currentRuntime()
      const entry = runtime?.getAgentStatusSnapshotFn?.().find((row) => row.paneKey === paneKey)
      if (!entry) {
        return null
      }
      return {
        prompt: entry.prompt ?? '',
        lastAssistantMessage: entry.lastAssistantMessage ?? null,
        transcriptPath: entry.providerSession?.transcriptPath?.trim() || null
      }
    },
    dispatchRows: async () => {
      const db = (await currentRuntime())?.getExistingOrchestrationDb() ?? null
      return db ? readIdleRecoveryDispatchRows(db) : []
    }
  }
}
