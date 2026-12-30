// Agent guards (FORK.md, SLRM-2385): how a guard reaches an agent, wired to this process. The
// service sees only `AgentGuardActPorts`, so its rules are tested without a chat host or terminal.
// - A chat's warning is steered into its running turn through the app's normal send.
// - A chat is paused through its host's own cancel, the Stop button's path, which also holds its
//   queued messages as the Stop button does.
// - A terminal agent's warning is typed like orchestration mail, only when no dialog or draft is
//   up; it is paused with Esc, only on proof that the agent (not a shell) reads the terminal and
//   while Orca's own Stop would press it (BAD-2095); a stop held back is tried again.
// - While Pause all is on (BAD-818) a warning goes only into a running turn: one that would start
//   a turn (the agent at rest, or its state unknown) is 'held', and the engine sends it at
//   resume-all. Stops always go.
// Keep electron out of this file: the headless server bundles it too.
import { randomUUID } from 'node:crypto'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AgentSessionPreDispatchError } from '../../native-chat/agent-session-wire/operations/structured-agent-session-operation-settlement'
import { chatStatusInTurn } from '../../runtime/orchestration/terminal-authority/release/worker-auto-release-activity'
import { sendAgentTurn } from '../../runtime/orchestration/turn-delivery/send-agent-turn'
import { createLaunchedAgentWriteGuard } from '../../runtime/terminal/wait/launched-agent-write-guard'
import { forkStopChatTurn } from '../chat-host-turn-stop'
import { readChatJournalTailSettled } from '../chat-journal-tail'
import { idleRecoveryTerminalPort } from '../idle-recovery/idle-recovery-ports'

import { ownRunTerminalEnd, type RunTerminalRuntime } from './agent-guards-run-terminal'
import type { AgentGuardStopRetry } from './agent-guards-owed-stops'
import { isForkPauseAllEngaged, onForkPauseAllChanged } from '../pause-all/pause-all-state'

const CALLER_KEY = 'trusted-local:fork-agent-guards'
const CHAT_SEND_BUDGET_MS = 20_000

/** held: Pause all keeps a warning that would start a turn until resume-all. */
export type AgentGuardSendOutcome = 'sent' | 'refused' | 'unknown' | 'held'

export type AgentGuardActPorts = {
  /** Null when this host has no such chat. */
  chatInTurn: (sessionId: string) => boolean | null
  chatTail: (sessionId: string) => Promise<readonly AgentJournalRenderItem[]>
  warnChat: (sessionId: string, text: string) => Promise<AgentGuardSendOutcome>
  /** True when the host took the cancel. */
  stopChat: (sessionId: string) => Promise<boolean>
  warnTerminal: (paneKey: string, agent: string, text: string) => Promise<AgentGuardSendOutcome>
  /** True when Esc went to the agent. */
  stopTerminal: (paneKey: string, agent: string) => Promise<boolean>
  /** BAD-2247: how to end the terminal this automation's run opened itself, with what runs in it. Null
   *  for a reused terminal, one a person typed in, or one Orca did not see start. */
  runTerminalEnd?: (paneKey: string, automationId: string) => (() => Promise<boolean>) | null
  /** Another try at a stop that was held back, only while the agent is still in its turn. */
  retryStopTerminal: (paneKey: string, agent: string) => Promise<AgentGuardStopRetry>
  /** Calls `listener` each time Pause all is released; resolves its unsubscribe. */
  onPauseAllReleased?: (listener: () => void) => () => void
}

export function liveAgentGuardActPorts(
  runtime: () => RunTerminalRuntime | null
): AgentGuardActPorts {
  const terminal = idleRecoveryTerminalPort(runtime)
  const chatInTurn = (sessionId: string): boolean | null => {
    const host = getStructuredAgentSessionHost()
    if (!host?.deps.store.getRecord(sessionId)) {
      return null
    }
    const summary = host.readStatusSummary(sessionId)
    return chatStatusInTurn(summary?.status) || summary?.hostExecutionPhase === 'starting'
  }
  const stopTerminal = async (paneKey: string, agent: string): Promise<boolean> => {
    const live = runtime()
    const bound = terminal.bind(paneKey)
    if (!live || !bound || !isTuiAgent(agent)) {
      return false
    }
    const guard = createLaunchedAgentWriteGuard(live, agent, { unprovableHost: 'refuse' })
    try {
      // Esc on a dialog would answer it: leave an agent that asks something to the person.
      if (live.parts.mail.refusesTurnStop(bound.binding.ptyId)) {
        return false
      }
      const sent = await live.parts.input.sendTerminal(
        bound.handle,
        { text: '\x1b', enter: false },
        {
          inputKind: 'orchestration',
          beforeWrite: async (ptyId) => {
            await guard.beforeWrite(ptyId)
            // A dialog can open while the agent is being proven.
            if (live.parts.mail.refusesTurnStop(ptyId)) {
              throw new Error('agent_guard_stop_held')
            }
          }
        }
      )
      return sent.accepted
    } catch {
      return false
    } finally {
      guard.dispose()
    }
  }
  // Pause all (BAD-818): a chat not seen in a turn would take the warning as a new turn.
  const chatHeld = (sessionId: string): boolean =>
    isForkPauseAllEngaged() && chatInTurn(sessionId) !== true
  return {
    chatInTurn,
    chatTail: async (sessionId) => {
      const host = getStructuredAgentSessionHost()
      return host ? (await readChatJournalTailSettled(host, sessionId)).items : []
    },
    warnChat: async (sessionId, text) => {
      const host = getStructuredAgentSessionHost()
      const record = host?.deps.store.getRecord(sessionId)
      if (!host || !record) {
        return 'refused'
      }
      try {
        const outcome = await sendAgentTurn({
          kind: 'structured-session',
          host,
          sessionId,
          callerKey: CALLER_KEY,
          budgetMs: CHAT_SEND_BUDGET_MS,
          turn: {
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
            operationId: `${String(Date.now()).padStart(13, '0')}-${randomUUID().replaceAll('-', '')}`,
            expectedRuntimeFence: record.lease.runtimeFence,
            // Into the running turn, where the agent is retrying; a chat at rest takes it as a turn.
            delivery: 'now',
            // Checked at admission, so a chat that came to rest meanwhile is held too.
            beforeRun: () => {
              if (chatHeld(sessionId)) {
                throw new AgentSessionPreDispatchError('fork_pause_all_held')
              }
            }
          }
        })
        return outcome.kind === 'refused' ? 'refused' : 'sent'
      } catch (error) {
        if (!(error instanceof AgentSessionPreDispatchError)) {
          return 'unknown'
        }
        return chatHeld(sessionId) ? 'held' : 'refused'
      }
    },
    stopChat: async (sessionId) => {
      const host = getStructuredAgentSessionHost()
      return host ? forkStopChatTurn(host, sessionId, CALLER_KEY) : false
    },
    warnTerminal: async (paneKey, agent, text) => {
      const live = runtime()
      const bound = terminal.bind(paneKey)
      if (!live || !bound) {
        return 'refused'
      }
      // Pause all (BAD-818): typed in only while the agent is seen in a turn.
      const held = async (): Promise<boolean> =>
        isForkPauseAllEngaged() && (await terminal.refusal(paneKey, bound.handle)) !== 'in-turn'
      // The gate orchestration mail uses: never typed over a dialog or a draft.
      const clear = async (): Promise<boolean> => {
        try {
          return live.parts.mail.readTerminalMailHold(bound.handle) === null && !(await held())
        } catch {
          return false
        }
      }
      const outcome = (await clear()) ? await terminal.send(bound, agent, text, clear) : 'refused'
      if (outcome === 'refused' && (await held())) {
        return 'held'
      }
      return outcome === 'queued' ? 'sent' : outcome
    },
    stopTerminal,
    runTerminalEnd: (paneKey, automationId) => {
      const live = runtime()
      return live && ownRunTerminalEnd(live, paneKey, automationId)
    },
    retryStopTerminal: async (paneKey, agent) => {
      const live = runtime()
      const bound = terminal.bind(paneKey)
      if (!live || !bound) {
        return 'over'
      }
      const { handle, binding } = bound
      try {
        if (live.parts.mail.refusesTurnStop(binding.ptyId)) {
          return 'held'
        }
        if (
          !live.parts.workers.isWorkerAgentInTurn({ pane_key: paneKey, terminal_handle: handle })
        ) {
          return 'over'
        }
      } catch {
        return 'held'
      }
      return (await stopTerminal(paneKey, agent)) ? 'stopped' : 'held'
    },
    onPauseAllReleased: (listener) =>
      onForkPauseAllChanged((state) => {
        if (!state.engaged) {
          listener()
        }
      })
  }
}
