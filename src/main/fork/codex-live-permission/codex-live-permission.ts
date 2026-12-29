// BAD-2177 (FORK.md "Codex goal runs at the mode shown"): a permission mode picked in a Codex chat
// reaches the turns Codex starts by itself. A goal's next turns ran at the policy of the last
// message, so a goal moved from Full access to Ask went on with Full access. A pick is now written
// to the thread (`thread/settings/update`), which Codex applies from its next turn. When Codex does
// not take a narrower mode, the goal is paused, the chat says so, and it is not resumed until a
// message or a later try carried the mode. When the pause is refused too, the chat says that the goal
// still runs in the old mode (BAD-2202).
import { randomUUID } from 'node:crypto'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentSessionHostStatusBody } from '#shared/agent-session/view/agent-session-host-status-rows'
import { agentPermissionSettingsSourceName } from '#shared/agent-launch/permissions/agent-permission-settings-source'
import { agentChatPermissionModeCopy } from '#shared/agent-session/options/permissions/structured-agent-session-permission-option'
import { readRecord } from '../../codex/app-server/codex-item-field-readers'
import {
  readCodexThreadId,
  readCodexTurnId
} from '../../codex/app-server/codex-structured-thread-facts'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../../codex/structured/session-lifecycle/codex-structured-session-state'
import { reportedCodexPermissionMode } from '../../codex/structured/threads/codex-structured-thread-open'
import {
  codexPermissionRequiresAcquisition,
  codexTurnPermission,
  prepareCodexTurnPermission
} from '../../codex/structured/turns/codex-structured-turn-permission'
import { codexStopTarget } from '../../codex/structured/turns/codex-structured-turn-open-wait'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import type { ForkCodexLivePermission } from './codex-live-permission-state'

type Permissions = NonNullable<CodexSession['permissions']>

const WRITE_TIMEOUT_MS = 10_000
const RANK: Partial<Record<AgentChatPermissionChoice, number>> = {
  ask: 0,
  auto: 1,
  'full-access': 2
}

const liveOf = (state: Permissions): ForkCodexLivePermission =>
  (state.live ??= { picks: 0, writes: 0 })

/** Only a step known to be wider; an unknown policy (the agent's own settings) counts as narrowing. */
function widens(from: AgentChatPermissionChoice, to: AgentChatPermissionChoice): boolean {
  const [a, b] = [RANK[from], RANK[to]]
  return a !== undefined && b !== undefined && b > a
}

function modeLabel(mode: AgentChatPermissionChoice): string {
  return mode === 'own'
    ? `${agentPermissionSettingsSourceName('codex')} settings`
    : agentChatPermissionModeCopy('codex', mode).label
}

const bounded = (timeoutMs: number | undefined): number =>
  Math.min(timeoutMs ?? WRITE_TIMEOUT_MS, WRITE_TIMEOUT_MS)

/** Writes `mode` as the thread's policy from its next turn on. Throws when Codex did not take it. */
async function writeMode(
  session: CodexSession,
  state: Permissions,
  mode: AgentChatPermissionChoice,
  timeoutMs: number | undefined,
  applied: () => void
): Promise<void> {
  const live = liveOf(state)
  const { picks } = live
  if (mode === 'auto') {
    await prepareCodexTurnPermission(session, mode)
    if (live.picks !== picks) {
      return
    }
  }
  if (mode === 'own' || codexPermissionRequiresAcquisition(session, mode)) {
    throw new Error(`codex takes ${mode} only when it starts`)
  }
  const permission = codexTurnPermission(session, mode)
  const write = (live.writes += 1)
  await session.connection.request(
    'thread/settings/update',
    { threadId: session.threadId, ...permission },
    {
      timeoutMs: bounded(timeoutMs),
      // On the reply itself: the next turn/started can be in the same chunk of output.
      onReply: (result) => {
        if (result === undefined || live.writes !== write) {
          return
        }
        live.failed = false
        live.next = {
          mode,
          reported: reportedCodexPermissionMode({
            ...permission,
            sandbox: permission.sandboxPolicy
          })
        }
        if (codexStopTarget(session) === null) {
          takeNext(session, state)
          applied()
        }
      }
    }
  )
}

/** The written mode is the running one from here. */
function takeNext(session: CodexSession, state: Permissions): void {
  const next = state.live?.next
  if (next) {
    delete state.live?.next
    state.appliedMode = next.mode
    session.reportedOptions.reportedPermissionMode = next.reported
  }
}

async function pauseActiveGoal(session: CodexSession, timeoutMs: number): Promise<boolean> {
  const { connection, threadId } = session
  const read = readRecord(await connection.request('thread/goal/get', { threadId }, { timeoutMs }))
  if (readRecord(read.goal).status !== 'active') {
    return false
  }
  const paused = { threadId, status: 'paused', origin: 'user' }
  await connection.request('thread/goal/set', paused, { timeoutMs })
  return true
}

async function sayGoalPaused(sessionId: string, mode: AgentChatPermissionChoice): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const label = modeLabel(mode)
  const text = `Codex did not take "${label}" for the next turns of this goal, so Orca paused the goal. It applies from your next message; resume the goal after it.`
  await (host &&
    writeStructuredAgentSessionOrcaNote(host, sessionId, `fork-codex-mode:${randomUUID()}`, {
      kind: 'status',
      tone: 'warning',
      text
    }))
}

/** Neither the mode nor the pause was taken. A chat with no goal has nothing to say. */
async function sayGoalKeepsOldMode(sessionId: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const { journal } = await host.conversation(sessionId)
  if ((await journal.reads.threadGoalSource()).goal?.status === 'active') {
    await writeStructuredAgentSessionOrcaNote(host, sessionId, `fork-codex-mode:${randomUUID()}`, {
      ...agentSessionHostStatusBody('codex-goal-old-mode'),
      tone: 'warning'
    })
  }
}

function reportMode(
  deps: CodexStructuredSessionAdapterDeps,
  sessionId: string,
  session: CodexSession
): void {
  deps.onEvent?.({
    type: 'options-reported',
    sessionId,
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: {
      model: '',
      reportedPermissionMode: session.reportedOptions.reportedPermissionMode
    }
  })
}

/** The adapter's `applyPermissionMode`. */
export function forkCodexApplyPermissionMode(
  sessions: ReadonlyMap<string, CodexSession>,
  deps: () => CodexStructuredSessionAdapterDeps
): NonNullable<StructuredAgentSessionAdapter['applyPermissionMode']> {
  return async ({ sessionId, fence, mode }) => {
    const session = sessions.get(sessionId)
    const state = session?.permissions
    // A read-only run asks whatever its chat picked.
    if (!session || !state || session.ended || session.fence !== fence || session.readOnly) {
      return
    }
    const live = liveOf(state)
    const pick = (live.picks += 1)
    const from = live.next?.mode ?? state.appliedMode ?? state.acquiredMode
    live.picked = mode
    const { requestTimeoutMs } = deps()
    const writing = writeMode(session, state, mode, requestTimeoutMs, () =>
      reportMode(deps(), sessionId, session)
    )
    live.pending = writing.catch(() => {})
    try {
      await writing
    } catch (error) {
      // A newer pick decides; its own write says how it went.
      if (live.picks !== pick || sessions.get(sessionId) !== session) {
        return
      }
      live.failed = true
      if (!widens(from, mode)) {
        await pauseActiveGoal(session, bounded(requestTimeoutMs))
          .then(
            (paused) => (paused ? sayGoalPaused(sessionId, mode) : undefined),
            () => sayGoalKeepsOldMode(sessionId)
          )
          .catch((failure: unknown) =>
            console.warn('[fork-codex-mode] could not write the goal line', failure)
          )
      }
      throw error
    }
  }
}

/** Hook (codex-structured-session-adapter.ts `emit`): a turn that opened runs the written mode. */
export function forkCodexTurnOpenedAtMode(
  deps: CodexStructuredSessionAdapterDeps,
  session: CodexSession,
  event: { sessionId: string; method: string; params: unknown }
): void {
  if (
    event.method === 'turn/started' &&
    session.permissions?.live?.next &&
    readCodexTurnId(event.params) &&
    (readCodexThreadId(event.params) ?? session.threadId) === session.threadId
  ) {
    takeNext(session, session.permissions)
    reportMode(deps, event.sessionId, session)
  }
}

/** Hook (codex-structured-turn-start.ts): a message carries the mode itself. Call the result once
 *  Codex took it. */
export function forkCodexTurnCarriesMode(state: Permissions | undefined): () => void {
  const live = state?.live
  if (!live) {
    return () => {}
  }
  const write = (live.writes += 1)
  delete live.next
  return () => {
    if (live.writes === write) {
      live.failed = false
    }
  }
}

/** Hook (codex-structured-thread-goal.ts): null when a goal may start work at the mode shown, else why not. */
export async function forkCodexGoalModeRefusal(
  session: CodexSession,
  timeoutMs: number | undefined
): Promise<string | null> {
  const state = session.permissions
  await state?.live?.pending
  if (!state?.live?.failed || !state.live.picked || session.readOnly) {
    return null
  }
  const mode = state.live.picked
  try {
    await writeMode(session, state, mode, timeoutMs, () => {})
    return null
  } catch {
    return `Codex could not apply "${modeLabel(mode)}" to this goal. This goal change was not sent. Send a message first, which applies it, and try again.`
  }
}
