// BAD-1313: the compare view reads an attempt's Tests: and Checks: lines from its worker's report.
// The worker's real `orca orchestration send --type worker_done` goes through the real RPC
// dispatcher into the orchestration store, which keeps the report as JSON; the real
// fork.bestOf.record and fork.bestOf.show then answer the facts `orca best-of show` prints.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    isPackaged: () => false
  }),
  hasAppEnvironment: () => true
}))
vi.mock('electron', () => ({
  app: { getPath: () => paths.userData },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { ForkBestOfShowResult } from '../../../shared/fork/best-of/best-of-wire'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import { ORCHESTRATION_HANDLERS } from '../../../cli/orchestration/orchestration-handlers'
import { formatForkBestOfShow } from '../../../cli/fork/best-of-format'

const IDENTITY_ENV = ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_AGENT_SESSION_ID']
const saved = new Map(IDENTITY_ENV.map((name) => [name, process.env[name]]))

let runtime: OrcaRuntimeService
let db: OrchestrationDb
let dispatcher: RpcDispatcher

const client = {
  call: async (method: string, params: unknown, options?: { orchestrationRequestId?: string }) => {
    const reply = await dispatcher.dispatch({
      id: `rpc-${method}`,
      authToken: 'tok',
      method,
      params,
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      ...(options?.orchestrationRequestId
        ? { orchestrationRequestId: options.orchestrationRequestId }
        : {})
    } as never)
    if (!reply.ok) {
      throw new RuntimeClientError(reply.error.code, reply.error.message, reply.error.data)
    }
    return reply
  }
}

beforeEach(async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'best-of-checks-'))
  testState.dir = paths.userData
  for (const name of IDENTITY_ENV) {
    delete process.env[name]
  }
  const { OrcaRuntimeService } = await import('../../runtime/orca-runtime')
  runtime = new OrcaRuntimeService(createStore() as never)
  db = new OrchestrationDb(':memory:')
  runtime.parts.crew.setOrchestrationDb(db)
  dispatcher = new RpcDispatcher({ runtime, methods: await loadAllRpcMethods() })
})

afterEach(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  db.close()
  await closeTestStores()
  rmSync(paths.userData, { recursive: true, force: true })
})

/** One attempt's worker and its own worker_done, sent as the worker sends it. */
async function attemptReporting(runId: string, worker: string, body: string) {
  const taskId = db.tasks.createTask({ runId, spec: 'Try the parser.' }).id
  const dispatchId = createRootDispatch(db, taskId, worker).id
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  try {
    await ORCHESTRATION_HANDLERS['orchestration send']!({
      flags: new Map<string, string | boolean>(
        Object.entries({
          from: worker,
          type: 'worker_done',
          subject: 'Parser rewritten',
          body,
          'task-id': taskId,
          'dispatch-id': dispatchId,
          outcome: 'succeeded'
        })
      ),
      client,
      cwd: paths.userData,
      json: true
    } as never)
  } finally {
    log.mockRestore()
  }
  return { taskId, dispatchId }
}

describe('orca best-of show after the attempts report', () => {
  it("reads the Tests: and Checks: lines of each worker's report", async () => {
    const runId = db.runs.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    const one = await attemptReporting(
      runId,
      'term_one',
      'Rewrote the parser.\nAll done.\n\nTests: none\nChecks: none'
    )
    const two = await attemptReporting(
      runId,
      'term_two',
      'Rewrote it another way.\n\n- **Tests**: passed (12)\n- **Checks**: failed lint'
    )
    expect(db.tasks.getTask(one.taskId)?.status).toBe('completed')

    const recorded = await client.call('fork.bestOf.record', {
      prompt: 'Try the parser.',
      attempts: [
        { index: 1, agent: 'claude', host: 'here', runId, ...one },
        { index: 2, agent: 'codex', host: 'here', runId, ...two }
      ]
    })
    const id = (recorded.result as { run: { id: string } }).run.id
    const shown = (await client.call('fork.bestOf.show', { id })).result as ForkBestOfShowResult
    const checks = new Map(shown.facts.map((fact) => [fact.index, fact.checks]))
    expect(checks.get(1)).toEqual({ tests: 'not-run', checks: 'not-run' })
    expect(checks.get(2)).toEqual({ tests: 'pass', checks: 'fail' })

    const text = formatForkBestOfShow(shown.run, shown.facts, new Map())
    expect(text).toContain('tests not run, checks not run;')
    expect(text).toContain('tests pass, checks FAIL;')
    expect(text).not.toContain('not reported')
    // The report reads as the worker wrote it, not as the stored JSON.
    expect(text).toContain('     Parser rewritten\n')
    expect(text).toContain('     Rewrote the parser.\n')
    expect(text).not.toContain('"provenance"')
  })
})
