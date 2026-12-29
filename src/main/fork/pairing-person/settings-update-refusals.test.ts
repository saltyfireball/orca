// BAD-1549: every key upstream's settings.update refuses to an agent caller (the orca CLI) is one
// `orca settings` (fork.settings.update) does not write for an agent either: it needs a person or
// is read-only. Through the RPC dispatcher and upstream's real settings.update handler, for every
// key of the settings catalog; only the write behind the handler is stubbed. A merge that brings a
// new refusal upstream fails here until the key is classified in settings-access.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { CLIENT_UI_METHODS } from '../../runtime/rpc/methods/client-state/client-ui'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { forkSettingEntries } from '../../../shared/fork/settings-catalog/settings-catalog'
import {
  forkSettingNeedsPerson,
  forkSettingReadOnlyReason
} from '../../../shared/fork/settings-catalog/settings-access'
import { setForkPairingPersonConfirm } from './pairing-person-gate'

let runtime: OrcaRuntimeService

beforeEach(() => {
  runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.parts.commands.clientSettings, 'update').mockResolvedValue({} as never)
  // The fork's own person question says yes, so only upstream's refusals remain.
  setForkPairingPersonConfirm(async () => true)
})

afterEach(() => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
})

type DispatchOptions = Parameters<RpcDispatcher['dispatch']>[1]

const update = async (options: DispatchOptions, params: Record<string, unknown>) =>
  (
    await new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: '1', authToken: 'owner', method: 'settings.update', params },
      options
    )
  ).ok

const PAIRED_SCOPE = { kind: 'runtime-paired', grants: [] } as const
/** A person at a paired desktop app: the caller upstream takes every key from. */
const PAIRED_WINDOW: DispatchOptions = {
  caller: { kind: 'paired-device', deviceId: 'window-1' },
  clientKind: 'runtime',
  clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY],
  callerScope: PAIRED_SCOPE
}
/** The orca CLI on this host, and over a device's pairing (`--environment`). */
const AGENT_CALLERS: DispatchOptions[] = [
  { caller: { kind: 'local-cli' } },
  {
    caller: { kind: 'paired-device', deviceId: 'device-1', agent: true },
    clientKind: 'runtime',
    callerScope: PAIRED_SCOPE
  }
]

/** A value settings.update takes for `key` from a person's paired window, or undefined when it takes none. */
async function acceptedValue(key: string): Promise<{ value: unknown } | undefined> {
  const fallback = (getDefaultSettings('/home/someone') as Record<string, unknown>)[key]
  for (const value of [fallback, true, false, 1, 'x', [], {}]) {
    if (value !== undefined && (await update(PAIRED_WINDOW, { [key]: value }))) {
      return { value }
    }
  }
  return undefined
}

describe('settings.update and orca settings refuse an agent the same keys (BAD-1549)', () => {
  it('finds upstream refusing automatic account switching and the desktop-only keys', async () => {
    for (const key of ['automaticAccountSwitching', 'orchestrationWorkerAutoReleaseEnabled']) {
      const accepted = await acceptedValue(key)
      expect(accepted, key).toBeDefined()
      for (const caller of AGENT_CALLERS) {
        expect(await update(caller, { [key]: accepted?.value }), key).toBe(false)
      }
    }
  })

  it('lists every key settings.update refuses to an agent as needing a person or read-only', async () => {
    const refusedToAgent: string[] = []
    for (const { key } of forkSettingEntries()) {
      const accepted = await acceptedValue(key)
      if (!accepted) {
        continue
      }
      for (const caller of AGENT_CALLERS) {
        if (!(await update(caller, { [key]: accepted.value }))) {
          refusedToAgent.push(key)
          break
        }
      }
    }
    expect(refusedToAgent.length).toBeGreaterThan(0)
    const writableByAgent = refusedToAgent.filter(
      (key) => !forkSettingNeedsPerson(key) && forkSettingReadOnlyReason(key) === null
    )
    expect(writableByAgent).toEqual([])
  })
})
