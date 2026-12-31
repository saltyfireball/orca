// BAD-2141 (FORK.md "A chat is named only from its own process"): a look-around or tidy-up run that
// clears its chat id is still refused every writing automation, orchestration and connector call,
// through the real dispatcher and handlers, on a real agent-session host and look-around store.
import { describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => paths.userData, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('#shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import { FINCH, WREN, WRITES } from './session-caller-writes.test-fixture'
import {
  AGENT,
  CLI,
  effectsOf,
  inPane,
  IN_TERMINAL,
  METHODS,
  personsPane,
  processes,
  registerCallerRig,
  requestFrom,
  send,
  SHELL,
  twoBots,
  under
} from './session-caller-rig.test-fixture'

registerCallerRig(paths)

const NO_ID = { ORCA_AGENT_SESSION_ID: undefined }
const CREATE = WRITES['automation.create'].params
const LOOK = { ok: false, why: expect.stringContaining('Looking around can only read') }

/** Wren's chat is Finch's look-around (or tidy-up) run, as the store records one. */
async function runningAs(kind: 'look' | 'tidy-up' | null) {
  const rig = await twoBots({}, { oneHome: true })
  const dispatcher = new RpcDispatcher({
    runtime: rig.runtime,
    methods: [...METHODS, ...ORCHESTRATION_METHODS]
  })
  const two = { ...rig, dispatcher }
  if (kind) {
    const runs = { runs: [], pastSessionIds: [WREN] }
    rig.runtime.parts.bots.lookAround.update('bot-finch', (state) => ({
      state: { ...state, ...(kind === 'look' ? runs : { tidyUp: runs }) },
      result: null
    }))
  }
  under(AGENT[WREN]!)
  const call = (
    method: string,
    params: Record<string, unknown>,
    env: Record<string, string | undefined> = NO_ID
  ) =>
    send(two, {
      ...requestFrom(WREN, WREN, method, params, env),
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
    })
  return { two, call }
}

describe('a look-around run that cleared its chat id', () => {
  it('is refused each writing call, and still reads', async () => {
    const { two, call } = await runningAs('look')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CREATE is the same input automation.create takes here.
    const { id } = await two.runtime.parts.commands.automations.create({
      ...CREATE,
      enabled: true
    } as never)
    const before = effectsOf(two)
    const writes: [string, Record<string, unknown>][] = [
      ['automation.create', { ...CREATE, name: 'Orchard' }],
      ['automation.create', { ...CREATE, name: 'Orchard', callerSessionId: FINCH }],
      ['automation.update', { id, updates: { name: 'Orchard' } }],
      ['automation.delete', { id }],
      ['automation.runNow', { id }],
      ['automation.rerun', { automationId: id, runId: 'run-1' }],
      ['automation.cancelRun', { automationId: id, runId: 'run-1' }],
      ['connector.reply', WRITES['connector.reply'].params],
      ['orchestration.taskCreate', { spec: 'Water the plants.' }],
      ['orchestration.send', { to: 'term_a', subject: 'Hi', body: 'Hi.' }]
    ]
    for (const [method, params] of writes) {
      expect(await call(method, params), method).toMatchObject(LOOK)
    }
    // With its own id it is refused the same way, and detached it still holds its start's token.
    expect(await call('automation.runNow', { id }, {})).toMatchObject(LOOK)
    processes({ [CLI]: SHELL, [SHELL]: 1 })
    expect(await call('automation.delete', { id })).toMatchObject(LOOK)
    expect(effectsOf(two)).toEqual(before)
    expect(two.store.listAutomationRuns(id)).toEqual([])

    under(AGENT[WREN]!)
    expect(await call('automation.list', {})).toEqual({ ok: true })
    expect(await call('automation.runs', { automationId: id })).toEqual({ ok: true })
    expect(await call('orchestration.runList', {})).toEqual({ ok: true })
  })

  it('is refused as a tidy-up too', async () => {
    const { call } = await runningAs('tidy-up')
    expect(await call('automation.create', CREATE)).toMatchObject({
      ok: false,
      why: expect.stringContaining('A tidy-up only replies')
    })
  })
})

describe('callers that go as before', () => {
  it("an ordinary chat with no id, and a person's shell, on a host whose bot has looked around", async () => {
    const { two, call } = await runningAs('look')
    under(AGENT[FINCH]!)
    const asFinch = requestFrom(FINCH, FINCH, 'automation.create', { ...CREATE }, NO_ID)
    expect(await send(two, asFinch)).toEqual({ ok: true })
    const shell = { ...IN_TERMINAL, ...NO_ID }
    personsPane()
    inPane()
    expect(await call('automation.create', { ...CREATE, name: 'Orchard' }, shell)).toEqual({
      ok: true
    })
    expect(effectsOf(two)).toEqual(['automation Garden', 'automation Orchard'])
  })

  it('the window, whose process is never read, and nobody is asked where no bot looked around', async () => {
    const { two } = await runningAs('look')
    const forkSocketPeerPid = vi.fn(async () => CLI)
    const { orchestrationCompatibilityEvidence: _none, ...request } = requestFrom(
      WREN,
      WREN,
      'automation.create',
      { ...CREATE },
      NO_ID
    )
    const reply = await two.dispatcher.dispatch(request, {
      caller: { kind: 'desktop' },
      forkSocketPeerPid
    })
    expect(reply).toMatchObject({ ok: true })
    expect(forkSocketPeerPid).not.toHaveBeenCalled()
    expect(two.runtime.parts.bots.lookAround.hasRuns()).toBe(true)
  })
})
