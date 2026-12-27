// BAD-1508 (FORK.md "Restart a chat's agent"): stop a chat's agent process and start it again on
// the same conversation, keeping its tab and history. The stop is the stock idle sweep's
// (`sweepNow`, as Sleepers' sleep now), so a turn, a pending question, queued or mid-delivery
// sends, open child work or a provider that does not confirm it is idle refuse it as they refuse a
// sleep. The start is the host's own operation start, which reopens the conversation as a reopen
// does (the agent's session/load or resume).
import type {
  ForkAgentProgramStale,
  ForkAgentRestartResult
} from '../../../shared/fork/agent-restart'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { forkSleepersSweep } from '../sleepers/sleepers-sweep-registry'
import { forkHostAgentStart } from './host-agent-start'
import { forkAgentLaunchNote, customAgentDefinitionKey } from './agent-launch-notes'
import { forkCustomAcpAgentNamed } from '../custom-acp-agents/custom-acp-agents-host'
import { PROCESS_START_TIME_TOLERANCE_MS } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  agentProgramPaths,
  changedProgramFile,
  type AgentProgramPaths
} from './agent-program-files'

/** How long a restart waits for the new agent before answering; a slower start goes on. */
const START_WAIT_MS = 45_000

type RunningHost = { reads: Pick<StructuredAgentSessionHost['reads'], 'agentRunning'> }
type RestartHost = Pick<StructuredAgentSessionHost, 'readStatusSummary'> & RunningHost

function busy(host: RestartHost, sessionId: string): boolean {
  const summary = host.readStatusSummary(sessionId)
  return summary?.status === 'working' || summary?.hostExecutionPhase === 'starting'
}

export async function restartForkChatAgent(
  host: RestartHost,
  sessionId: string
): Promise<ForkAgentRestartResult> {
  const sweep = forkSleepersSweep()
  const start = forkHostAgentStart()
  if (!sweep || !start) {
    return { restarted: false, sessionId, reason: 'unavailable' }
  }
  if (busy(host, sessionId)) {
    return { restarted: false, sessionId, reason: 'working' }
  }
  const wasRunning = host.reads.agentRunning(sessionId)
  if (wasRunning) {
    await sweep.sweepNow(sessionId).catch(() => undefined)
    if (host.reads.agentRunning(sessionId)) {
      return { restarted: false, sessionId, reason: 'working' }
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    start(sessionId).catch((error: unknown) => ({
      ok: false as const,
      message: error instanceof Error ? error.message : String(error)
    })),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), START_WAIT_MS)
    })
  ]).finally(() => clearTimeout(timer))
  if (outcome && !outcome.ok) {
    const startFailed =
      'refusal' in outcome ? outcome.refusal.message || outcome.refusal.code : outcome.message
    return { restarted: true, sessionId, wasRunning, startFailed }
  }
  return { restarted: true, sessionId, wasRunning }
}

const CHECK_REUSE_MS = 60_000
const checks = new Map<string, { pid: number; at: number; changedFile: string | null }>()
const programPaths = new WeakMap<object, Promise<AgentProgramPaths>>()

/** Whether the chat's running custom agent runs other code than a launch now would: its saved
 *  definition changed, or a program file is newer than the process. A file scan is reused for a
 *  minute per process, so a chat asking on every focus costs one scan a minute. */
export async function checkForkChatAgentProgram(
  host: RunningHost,
  sessionId: string,
  now = Date.now()
): Promise<ForkAgentProgramStale | null> {
  const note = forkAgentLaunchNote(sessionId)
  const agent = note ? forkCustomAcpAgentNamed(note.agentName) : null
  if (!note || !agent || !host.reads.agentRunning(sessionId)) {
    return null
  }
  const commandChanged =
    note.definitionKey !== null && note.definitionKey !== customAgentDefinitionKey(agent)
  let check = checks.get(sessionId)
  if (!check || check.pid !== note.pid || now - check.at >= CHECK_REUSE_MS) {
    let paths = programPaths.get(note)
    if (!paths) {
      paths = agentProgramPaths(note.launch)
      programPaths.set(note, paths)
    }
    // A start time read to the second may trail the real start; a file saved just before is not news.
    const since = note.startedAt + PROCESS_START_TIME_TOLERANCE_MS
    const changedFile = await changedProgramFile(await paths, since)
    check = { pid: note.pid, at: now, changedFile }
    checks.set(sessionId, check)
  }
  return commandChanged || check.changedFile
    ? { commandChanged, ...(check.changedFile ? { changedFile: check.changedFile } : {}) }
    : null
}

/** Test seam. */
export function resetForkChatAgentProgramChecksForTests(): void {
  checks.clear()
}
