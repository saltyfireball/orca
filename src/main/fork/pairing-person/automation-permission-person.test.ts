// BAD-1894: an automation's saved permission mode starts every run's chat at it, so an agent's
// `automation.create` or `automation.update` that saves a mode wider than the owner's default for that
// agent (picked, or named by its arguments) waits for a person, and is refused with no window. A
// mode no wider than the default or than the automation already had, and the window's and a phone's
// saves, go at once. Through the RPC dispatcher, the real automation methods and a real store.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY as STRUCTURED } from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

type Options = Parameters<RpcDispatcher['dispatch']>[1]
// The orca CLI with the chat its environment names, which no host binding vouches for: an agent.
const AGENT: Options = { caller: { kind: 'local-cli' } }
const AGENT_CHAT = { callerSessionId: '22222222-2222-4222-8222-222222222222' }
const WINDOW: Options = { caller: { kind: 'desktop' } }
const PHONE: Options = {
  caller: { kind: 'paired-device', deviceId: 'phone-1' },
  clientKind: 'mobile',
  clientCapabilities: [STRUCTURED]
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-automation-permission-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  setForkPairingPersonConfirm(null)
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  vi.restoreAllMocks()
})

async function host(ownerDefault = 'ask') {
  const store = await createStore()
  store.updateSettings({ nativeChatPermissionMode: ownerDefault } as never)
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'Studio', badgeColor: '#fff', addedAt: 1 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  let n = 0
  const call = (method: string, params: Record<string, unknown>, options: Options) =>
    dispatcher.dispatch({ id: `req-${++n}`, authToken: 'tok', method, params }, options)
  const create = (name: string, options: Options, extra: Record<string, unknown> = {}) =>
    call(
      'automation.create',
      {
        name,
        prompt: 'Run the checks.',
        agentId: 'claude',
        repo: 'id:r1',
        workspaceMode: 'new_per_run',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: Date.now() - 3_600_000,
        ...(options === AGENT ? AGENT_CHAT : {}),
        ...extra
      },
      options
    )
  const update = (id: string, updates: Record<string, unknown>, options: Options) =>
    call('automation.update', { id, updates, ...(options === AGENT ? AGENT_CHAT : {}) }, options)
  const saved = (name: string): Automation | undefined =>
    store.listAutomations().find((automation) => automation.name === name)
  return { create, update, saved }
}

const pick = (permissionMode: string) => ({ launchSetupPatch: { choices: { permissionMode } } })

function recordAsks(answer = true): PairingPersonAsk[] {
  const asks: PairingPersonAsk[] = []
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return answer
  })
  return asks
}

describe("an agent's automation at a wider permission mode waits for a person (BAD-1894)", () => {
  it('refuses a create at full access, picked or by its arguments, with no window', async () => {
    const h = await host()
    const asks = [
      pick('full-access'),
      pick('auto'),
      {
        launchSetupPatch: { arguments: { kind: 'value', value: '--dangerously-skip-permissions' } }
      }
    ]
    for (const [i, extra] of asks.entries()) {
      const reply = await h.create(`Nightly ${i}`, AGENT, extra)
      expect(reply.ok, JSON.stringify(extra)).toBe(false)
      expect(JSON.stringify(reply)).toMatch(
        /Refused: widening a chat's permission mode .* needs a person/
      )
      expect(h.saved(`Nightly ${i}`)).toBeUndefined()
    }
  })

  it('asks once and saves after Allow, and saves nothing on a no', async () => {
    const h = await host()
    const asks = recordAsks()
    expect((await h.create('Nightly', AGENT, pick('full-access'))).ok).toBe(true)
    expect(asks.map((ask) => ask.action)).toEqual(['chat-permission'])
    expect(asks[0]!.detail).toMatch(/"Nightly" would start every claude run at full-access/)
    expect(h.saved('Nightly')?.launchPreferences?.permissionMode).toBe('full-access')
    recordAsks(false)
    expect((await h.create('Weekly', AGENT, pick('full-access'))).ok).toBe(false)
    expect(h.saved('Weekly')).toBeUndefined()
  })

  it('goes at once for no mode, the default, the window and a phone', async () => {
    const h = await host()
    const asks = recordAsks()
    expect((await h.create('Plain', AGENT)).ok).toBe(true)
    expect((await h.create('At ask', AGENT, pick('ask'))).ok).toBe(true)
    expect((await h.create('Window', WINDOW, pick('full-access'))).ok).toBe(true)
    expect((await h.create('Phone', PHONE, pick('full-access'))).ok).toBe(true)
    expect(asks).toEqual([])
  })

  it('goes at once when the owner already starts new chats at full access', async () => {
    const h = await host('full-access')
    const asks = recordAsks()
    expect((await h.create('Open', AGENT, pick('full-access'))).ok).toBe(true)
    expect(asks).toEqual([])
  })

  it("asks before an agent's edit widens the saved mode, not before one that keeps it", async () => {
    const h = await host()
    const made = await h.create('Owner job', WINDOW, pick('ask'))
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const job = h.saved('Owner job')!
    const refused = await h.update(job.id, pick('full-access'), AGENT)
    expect(JSON.stringify(refused)).toMatch(
      /Refused: widening a chat's permission mode .* needs a person/
    )
    expect(h.saved('Owner job')?.launchPreferences?.permissionMode).toBe('ask')
    // The person set full access; an agent's edit that keeps it, or names it again, is not a widening.
    expect((await h.update(job.id, pick('full-access'), WINDOW)).ok).toBe(true)
    const asks = recordAsks()
    await h.update(job.id, { prompt: 'Run the checks twice.' }, AGENT)
    await h.update(job.id, pick('full-access'), AGENT)
    expect(asks.map((ask) => ask.action)).not.toContain('chat-permission')
  })
})
