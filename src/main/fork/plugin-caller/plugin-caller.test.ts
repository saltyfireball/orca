// BAD-1923: a plugin's runtime call, made through upstream's in-process plugin RPC
// (pluginRuntimeRpc, the real dispatcher) and the plugin host's effect call (pluginHostEffect with
// a real call scope), is the plugin's, not a person's: an owner-held setting asks a person and is
// refused with no window, a pane it starts is judged as an agent's, and a workspace it creates
// runs no repository programs. A person's press in the plugin's frame vouches for one call.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { defineMethod, type RpcContext } from '../../runtime/rpc/core'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { pluginRuntimeRpc } from '../../plugins/runtime/plugin-runtime-rpc'
import { createPluginHostCallScope } from '../../plugins/runtime/plugin-service-host-call'
import { pluginHostEffect } from '../../plugins/workers/host-api/plugin-host-runtime-call'
import type { PluginHostMethodContext } from '../../plugins/workers/host-api/plugin-host-method-bind'
import type { ValidDiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { forkPaneTypist } from '../pairing-person/pane-starter-judge'
import { forkAgentCreateProgramsOff } from '../repo-programs-off/agent-create-caller'

type Store = ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>

const PLUGIN = { key: 'made-up-publisher.board', name: 'Made-up Board' }

let runtime: OrcaRuntimeService
let settings: GlobalSettings
let writes: Record<string, unknown>[]

/** Answers how the gates judged the call it is made in. */
const JUDGE_METHOD = defineMethod({
  name: 'test.judgeCaller',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: z.looseObject({}),
  handler: async (_params, context: RpcContext) => ({
    paneTypist: await forkPaneTypist(context),
    create: await forkAgentCreateProgramsOff(context, {})
  })
})

function rpc() {
  return pluginRuntimeRpc(runtime, [...FORK_SETTINGS_METHODS, JUDGE_METHOD] as never)
}

const setReviewerGate = (call: ReturnType<typeof rpc>, plugin?: typeof PLUGIN) =>
  call('fork.settings.update', { set: { forkReviewerGate: false } }, plugin ? { plugin } : {})

beforeEach(() => {
  runtime = new OrcaRuntimeService()
  settings = { ...getDefaultSettings('/home/someone') }
  writes = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork.settings reads only getSettings.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => settings
  } as unknown as Store)
  forkCaptureSettingsSet(async (_event, update) => {
    writes.push(update)
    settings = { ...settings, ...update }
    return settings
  })
})

afterEach(() => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
})

describe("a plugin's runtime calls are not a person's (BAD-1923)", () => {
  it('refuses an owner-held setting on a host with no window, writing nothing', async () => {
    await expect(setReviewerGate(rpc(), PLUGIN)).rejects.toThrow(
      /needs a person.*plugin Made-up Board/
    )
    expect(writes).toEqual([])
  })

  it('asks a person in the app, naming the plugin, and writes after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await setReviewerGate(rpc(), PLUGIN)
    expect(asks.map((ask) => ask.askedBy)).toEqual([
      'plugin Made-up Board (made-up-publisher.board)'
    ])
    expect(settings.forkReviewerGate).toBe(false)
  })

  it('judges a pane it starts as not a person and turns repository programs off for its create', async () => {
    const answer = await rpc()('test.judgeCaller', {}, { plugin: PLUGIN })
    expect(answer).toEqual({
      paneTypist: 'plugin Made-up Board (made-up-publisher.board)',
      create: { forkRepoProgramsOff: true }
    })
  })

  it("lets one call a person's press in the frame made go at once, and asks for the next", async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope reads only these plugin fields.
    const admitted = {
      pluginKey: PLUGIN.key,
      rootDir: '/plugins/board',
      manifest: { name: PLUGIN.name }
    } as unknown as ValidDiscoveredPlugin
    const scope = createPluginHostCallScope(admitted, () => admitted, { forkPersonPress: true })
    const ctx: PluginHostMethodContext = {
      pluginId: PLUGIN.key,
      surface: 'panel',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: effects use only runtimeRpc.
      services: { runtimeRpc: rpc() } as PluginHostMethodContext['services'],
      scope
    }
    await pluginHostEffect(ctx, 'fork.settings.update', { set: { forkReviewerGate: false } })
    expect(asks).toEqual([])
    expect(settings.forkReviewerGate).toBe(false)
    await expect(
      pluginHostEffect(ctx, 'fork.settings.update', { set: { forkReviewerGate: true } })
    ).rejects.toThrow()
    expect(asks).toHaveLength(1)
    expect(settings.forkReviewerGate).toBe(false)
  })

  it('leaves a call with no plugin (the orca CLI in a person shell) as before', async () => {
    await setReviewerGate(rpc())
    expect(writes).toEqual([{ forkReviewerGate: false }])
  })
})
