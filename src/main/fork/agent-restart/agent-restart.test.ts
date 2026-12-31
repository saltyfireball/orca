// BAD-1508 proof: Restart agent and the old-code check through the real fork.agent.* handlers, the
// real chat host, its idle sweep and agent start, and a real custom ACP agent program (the made-up
// `pebble`, pebble-acp-agent.test-fixture.mjs, run from a small launcher in a temp folder so the
// test can age its program file without touching the repo).
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { FORK_AGENT_RESTART_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-restart'
import {
  FORK_AGENT_PROGRAM_CHECK_METHOD,
  FORK_AGENT_RESTART_METHOD,
  type ForkAgentProgramCheckResult,
  type ForkAgentRestartResult
} from '../../../shared/fork/agent-restart'
import { forkStopChatTurn } from '../chat-host-turn-stop'
import { resetForkCustomAcpEnvStoreForTests } from '../custom-acp-agents/custom-acp-agent-env-store'
import { resetForkCustomAcpAgentsHostForTests } from '../custom-acp-agents/custom-acp-agents-host'
import {
  CUSTOM_ACP_CALLER,
  PEBBLE,
  buildProviderSupervisor,
  callCustomAcp,
  chatRows,
  customAcpRuntime,
  reportEntries,
  requireHost,
  savePebble,
  sendChat,
  until,
  waitForRow
} from '../custom-acp-agents/custom-acp.test-fixture'
import { forkAgentLaunchNote, resetForkAgentLaunchNotesForTests } from './agent-launch-notes'
import { resetForkChatAgentProgramChecksForTests } from './agent-restart'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

let appRoot = ''
let work = ''
let programDir = ''
let program = ''
let report = ''

beforeAll(() => {
  appRoot = buildProviderSupervisor()
})

afterAll(() => {
  rmSync(appRoot, { recursive: true, force: true })
})

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'agent-restart-data-'))
  work = mkdtempSync(join(tmpdir(), 'agent-restart-work-'))
  programDir = mkdtempSync(join(tmpdir(), 'agent-restart-program-'))
  program = join(programDir, 'launcher.mjs')
  writeFileSync(program, `await import(${JSON.stringify(pathToFileURL(PEBBLE).href)})\n`)
  // Older than any process the test starts.
  // ast-grep-ignore: test-no-wall-clock -- sets real file mtimes the app compares with its own clock.
  utimesSync(program, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000))
  report = `${work}-report.jsonl`
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  await writeForkPauseAll(false, { by: 'test' })
  resetForkPauseAllCacheForTests()
  await stopStructuredAgentSessionRuntime()
  await closeTestStores()
  await resetForkAgentLaunchNotesForTests()
  resetForkChatAgentProgramChecksForTests()
  resetForkCustomAcpAgentsHostForTests()
  resetForkCustomAcpEnvStoreForTests()
  for (const path of [testState.dir, work, programDir, report]) {
    rmSync(path, { recursive: true, force: true })
  }
})

/** One fork.agent.* handler, its params parsed as the RPC layer does, from an in-process caller
 *  (or the local CLI, `caller`). */
async function call<T>(
  runtime: OrcaRuntimeService,
  name: string,
  raw: unknown,
  caller?: { kind: 'local-cli' }
): Promise<T> {
  const found = FORK_AGENT_RESTART_METHODS.find((entry) => entry.name === name)
  if (!found) {
    throw new Error(name)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the runtime and the caller fields an in-process caller leaves unset.
  const handler = found.handler as (params: unknown, ctx: never) => Promise<unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call names the result of the method it calls.
  return (await handler(found.params.parse(raw), { runtime, caller } as never)) as T
}

const programCheck = async (runtime: OrcaRuntimeService, sessionId: string) => {
  resetForkChatAgentProgramChecksForTests()
  return (
    await call<ForkAgentProgramCheckResult>(runtime, FORK_AGENT_PROGRAM_CHECK_METHOD, {
      sessionId
    })
  ).stale
}

const startPids = (): number[] =>
  reportEntries(report)
    .filter((entry) => entry.kind === 'start')
    .map((entry) => Number(entry.pid))

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1

describe('restarting a chat agent', () => {
  // Starts the real agent program twice under Orca's supervisor and the real chat host.
  it('notices old code, refuses mid-turn, and restarts on the same conversation', async () => {
    const { runtime } = await customAcpRuntime(appRoot, work)
    await savePebble(runtime, report, { args: [program] })
    const { sessionId } = await callCustomAcp<{ sessionId: string }>(
      runtime,
      'fork.customAcpAgents.startChat',
      { name: 'pebble', worktree: `id:r1::${work}`, prompt: 'please wait' }
    )

    // A running turn is refused and the agent keeps running.
    await waitForRow(sessionId, 'Waiting')
    expect(
      await call<ForkAgentRestartResult>(runtime, FORK_AGENT_RESTART_METHOD, { id: sessionId })
    ).toEqual({ restarted: false, sessionId, reason: 'working' })
    expect(alive(startPids()[0])).toBe(true)
    expect(await forkStopChatTurn(requireHost(), sessionId, CUSTOM_ACP_CALLER.callerKey)).toBe(true)
    await until(
      () => (requireHost().readStatusSummary(sessionId)?.status === 'working' ? null : true),
      'the turn to stop'
    )
    await sendChat(sessionId, 'hello pebble')
    await waitForRow(sessionId, 'Pebble heard you.')
    const firstPid = startPids().at(-1) ?? 0
    await until(
      () => (forkAgentLaunchNote(sessionId)?.pid === firstPid ? true : null),
      'the launch note'
    )

    // Current code: no notice. A program file newer than the process, then a changed saved
    // command, each make it old code.
    expect(await programCheck(runtime, sessionId)).toBeNull()
    // ast-grep-ignore: test-no-wall-clock -- sets real file mtimes the app compares with its own clock.
    const later = new Date(Date.now() + 60_000)
    utimesSync(program, later, later)
    expect(await programCheck(runtime, sessionId)).toEqual({
      commandChanged: false,
      changedFile: realpathSync(program)
    })
    // The edit is in the past by the time anyone restarts.
    // ast-grep-ignore: test-no-wall-clock -- sets real file mtimes the app compares with its own clock.
    utimesSync(program, new Date(Date.now() - 5_000), new Date(Date.now() - 5_000))
    await savePebble(runtime, report, { args: [program, '--edited'], replace: true })
    expect(await programCheck(runtime, sessionId)).toMatchObject({ commandChanged: true })

    // Idle: the old process goes, a new one reopens the same conversation, by its Orca session ID.
    const restarted = await call<ForkAgentRestartResult>(runtime, FORK_AGENT_RESTART_METHOD, {
      id: `orca_session_id:${sessionId}`
    })
    expect(restarted).toEqual({ restarted: true, sessionId, wasRunning: true })
    await until(() => (alive(firstPid) ? null : true), 'the old agent to exit')
    const newPid = await until(() => {
      const last = startPids().at(-1)
      return last !== undefined && last !== firstPid ? last : null
    }, 'a new agent')
    expect(alive(newPid)).toBe(true)
    const loads = reportEntries(report).filter((entry) => entry.method === 'session/load')
    expect(loads.at(-1)?.params).toMatchObject({ sessionId: 'pebble-conversation-1' })
    expect(reportEntries(report).filter((entry) => entry.method === 'session/new')).toHaveLength(1)
    expect(reportEntries(report).findLast((entry) => entry.kind === 'start')?.argv).toContain(
      '--edited'
    )

    // The new process runs the saved command as it is now, so the notice is gone.
    await until(
      () => (forkAgentLaunchNote(sessionId)?.pid === newPid ? true : null),
      'the new launch note'
    )
    expect(await programCheck(runtime, sessionId)).toBeNull()

    // History and tab stay; the chat carries on.
    expect(await chatRows(sessionId)).toContain('hello pebble')
    expect(requireHost().deps.store.getRecord(sessionId)).toBeTruthy()
    await sendChat(sessionId, 'are you still there')
    await until(
      async () => (occurrences(await chatRows(sessionId), 'Pebble heard you.') >= 2 ? true : null),
      'the reply after the restart'
    )
  }, 120_000)
})

// BAD-1541: an agent restarts its own chat's agent; another chat's asks a person; Pause all holds it.
describe("an agent's restart", () => {
  // Starts the real agent program several times under the real chat host.
  it("restarts only the agent's own chat, asks a person for another's, and starts nothing under Pause all", async () => {
    const { runtime } = await customAcpRuntime(appRoot, work)
    await savePebble(runtime, report, { args: [program] })
    const { sessionId } = await callCustomAcp<{ sessionId: string }>(
      runtime,
      'fork.customAcpAgents.startChat',
      { name: 'pebble', worktree: `id:r1::${work}`, prompt: 'hello pebble' }
    )
    await waitForRow(sessionId, 'Pebble heard you.')
    const restart = (fields: Record<string, string>) =>
      call<ForkAgentRestartResult>(
        runtime,
        FORK_AGENT_RESTART_METHOD,
        { id: `orca_session_id:${sessionId}`, ...fields },
        { kind: 'local-cli' }
      )
    const agentIn = (chat: string) => ({
      callerAgentMarker: 'CLAUDECODE',
      callerAgentSessionId: `orca_session_id:${chat}`
    })
    const starts = () => startPids().length
    // A new agent that is up and idle again, so the next restart is not refused as working.
    const settled = (after: number, what: string) =>
      until(() => {
        const pid = startPids().at(-1)
        const summary = requireHost().readStatusSummary(sessionId)
        return starts() > after &&
          forkAgentLaunchNote(sessionId)?.pid === pid &&
          summary?.status !== 'working' &&
          summary?.hostExecutionPhase !== 'starting'
          ? true
          : null
      }, what)
    const before = starts()

    // Another chat's agent: no window to ask in, so refused, and nothing stops or starts.
    await expect(restart(agentIn('some-other-chat'))).rejects.toThrow(
      /restarting another chat's agent needs a person, and an agent \(its shell has CLAUDECODE set\) asked/
    )
    expect(starts()).toBe(before)

    // Pause all: the agent's own chat starts nothing and says so; a person's restart goes.
    await writeForkPauseAll(true, { by: 'test' })
    const held = await restart(agentIn(sessionId))
    expect(held).toMatchObject({ restarted: false, sessionId, reason: 'paused' })
    expect(held.restarted ? '' : held.message).toMatch(
      /^Pause all is on, and an agent \(its shell has CLAUDECODE set\) ran `orca agent restart`/
    )
    expect(starts()).toBe(before)
    expect(await restart({})).toMatchObject({ restarted: true, sessionId })
    await settled(before, "the person's restart")
    await writeForkPauseAll(false, { by: 'test' })

    // Its own chat, idle: restarts as BAD-1508 built it.
    const mid = starts()
    expect(await restart(agentIn(sessionId))).toMatchObject({ restarted: true, sessionId })
    await settled(mid, "the agent's own restart")

    // Another chat's, after the person allows it in the app.
    setForkPairingPersonConfirm(async () => true)
    const last = starts()
    expect(await restart(agentIn('some-other-chat'))).toMatchObject({ restarted: true, sessionId })
    await settled(last, 'the allowed restart')
  }, 120_000)
})
