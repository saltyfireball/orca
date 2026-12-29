// BAD-1222: on a worker's server, `agent show` and `run-show` name the worker's coordinator (home
// machine, bot and chat) instead of only `peer:peerconv_...`. The start goes through the home's real
// `--on` route and remote-owned start into the server's real params schema and start step.
import { afterEach, describe, expect, it } from 'vitest'
import {
  removeRigFolders,
  rig
} from '../completion-contract/remote-owned-contract-rig.test-fixture'
import { ORCHESTRATION_RUN_METHODS } from '../../runtime/rpc/methods/orchestration/runs/runs'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { WorkerStartParams } from '../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  forkAgentWorkerRowLines,
  forkRunCoordinatorLine
} from '../../../shared/fork/agent-worker-line'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forkAgentRowsWithWorker, forkAgentWorkerLine } from './agent-worker-rows'
import { forkStartedByBotCarry } from '../worker-archive/worker-started-by-bot-carry'
import { forkRecordStartedByBot } from '../worker-archive/worker-started-by-bot'
import { resetForkTablesForTests } from '../fork-tables/fork-tables-client'

const WORKER_SESSION = '55555555-5555-4555-8555-555555555555'
const HOME_CHAT = '66666666-6666-4666-8666-666666666666'

afterEach(() => {
  removeRigFolders()
  resetForkTablesForTests()
})

function runShow(runtime: OrcaRuntimeService, id: string) {
  const method = (ORCHESTRATION_RUN_METHODS as readonly { name: string }[]).find(
    (entry) => entry.name === 'orchestration.runShow'
  ) as unknown as {
    params: { parse: (value: unknown) => unknown }
    handler: (params: unknown, ctx: unknown) => { forkCoordinator?: Record<string, string> }
  }
  return method.handler(method.params.parse({ id }), { runtime })
}

describe("a worker's coordinator on the server that runs it", () => {
  it('names the home machine and the bot the start carried, by session and by Run', async () => {
    const r = rig({ peerRun: true })
    // The home coordinator's terminal is the bot Pilot's, as the home's bot index tells it.
    Object.assign(r.homeCtx.runtime.parts.bots, {
      bots: { list: () => [{ id: 'bot-pilot', name: 'Pilot' }] },
      botChatTreeIndex: { botOfSession: () => null, botOfPane: () => 'bot-pilot' }
    })
    const taskId = await r.taskCreate({})
    const { dispatchId } = await r.startOnHome({ task: taskId })
    // The server's launch step, replaced in the rig, names the worker's chat session.
    r.serverDb.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(WORKER_SESSION, dispatchId)

    const worker = forkAgentWorkerLine(r.serverDb, WORKER_SESSION)
    expect(worker).toEqual({ dispatchId, coordinatedFrom: 'home', bot: 'Pilot' })
    const [row] = forkAgentRowsWithWorker(r.serverRuntime, WORKER_SESSION, [
      { title: 't' } as never
    ])
    expect(forkAgentWorkerRowLines(row as never)).toEqual([
      `  worker: dispatch:${dispatchId} · coordinated from home · bot Pilot`
    ])

    const runId = r.serverDb.dispatches.getDispatchContextById(dispatchId)!.run_id
    expect(r.serverDb.runs.getRun(runId)?.coordinator_handle).toMatch(/^peer:peerconv_/)
    const shown = runShow(r.serverRuntime, runId)
    expect(shown.forkCoordinator).toEqual({ coordinatedFrom: 'home', bot: 'Pilot' })
    expect(forkRunCoordinatorLine(shown)).toBe('\ncoordinator: coordinated from home · bot Pilot')
  })

  it("carries a coordinator chat's id with the start, and the server names it", async () => {
    const home = { bots: { list: () => [] } } as unknown as OrcaRuntimeService
    const carry = await forkStartedByBotCarry(
      home,
      { orcaSessionId: HOME_CHAT, paneKey: null },
      async () => null
    )
    const params = WorkerStartParams.parse({ from: 'run:peer', spec: 'x', ...carry })
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.peerRuns.admitPeerRun({
        peerFingerprint: 'home-peer',
        peerRun: { runId: 'run_home', conversationId: 'peerconv_0123456789ab', label: 'Front Desk' }
      })
      const task = db.tasks.createTask({ spec: 'x', runId: run.run_id })
      const dispatch = db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_w',
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      forkRecordStartedByBot(dispatch.id, params)
      db.db
        .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
        .run(WORKER_SESSION, dispatch.id)
      expect(forkAgentWorkerLine(db, WORKER_SESSION)).toEqual({
        dispatchId: dispatch.id,
        coordinatedFrom: 'Front Desk',
        chat: HOME_CHAT
      })
    } finally {
      db.close()
    }
  })
})
