// BAD-2020: an agent's repo.update that sets or clears a project's GitHub account binding waits for a
// person; the app's window, a paired window and a phone set it at once, and an agent's repo.update
// without ghAccount goes as before. Through the runtime socket with the owner's token, the RPC
// admission and the real repo methods; only the runtime's repo store is a stand-in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { REPO_METHODS } from '../../runtime/rpc/methods/projects/repo'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

const ALT = { host: 'github.com', user: 'heron-alt' }
const SET = { repo: 'repo-heron', updates: { ghAccount: ALT } }
const CLEAR = { repo: 'repo-heron', updates: { ghAccount: null } }
const RENAME = { repo: 'repo-heron', updates: { displayName: 'Heron' } }

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let written: Record<string, unknown>[]

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-repo-gh-account-person-'))
  runtime = new OrcaRuntimeService()
  written = []
  vi.spyOn(runtime, 'updateRepo').mockImplementation(async (_repo, updates) => {
    written.push(updates as Record<string, unknown>)
    // A folder row: the client view returns it as is, with no settings read.
    const row = { id: 'repo-heron', path: '/tmp/heron', displayName: 'heron', kind: 'folder' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method projects only these fields.
    return row as never
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...REPO_METHODS],
    userDataPath: rpcDir,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
  await server.stop()
  rmSync(rpcDir, { recursive: true, force: true })
})

const cliCall = (params: unknown) =>
  new RuntimeClient(rpcDir, 10_000, null, null).call<unknown>('repo.update', params)

const dispatch = (params: unknown, options: Parameters<RpcDispatcher['dispatch']>[1]) =>
  new RpcDispatcher({ runtime, methods: REPO_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method: 'repo.update', params },
    options
  )

describe("a project's GitHub account binding needs a person (BAD-2020)", () => {
  it('refuses the orca CLI on a host with no window, and writes nothing', async () => {
    for (const params of [SET, CLEAR]) {
      await expect(cliCall(params)).rejects.toThrow(
        /choosing which GitHub login a project.* needs a person, and the orca CLI on this host, calling the repo RPC directly asked\. This host has no Orca window/
      )
    }
    expect(written).toEqual([])
  })

  it('asks in the app naming the login, and writes only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    await expect(cliCall(SET)).rejects.toThrow(/needs a person/)
    expect(written).toEqual([])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['repo-gh-account', 'Use GitHub login heron-alt on github.com for project repo-heron.']
    ])
    allow = true
    await cliCall(SET)
    await cliCall(CLEAR)
    expect(written).toEqual([SET.updates, CLEAR.updates])
    expect(asks[2]!.detail).toBe(
      "Clear project repo-heron's GitHub login, so it falls back to the default."
    )
  })

  it("refuses a paired computer's orca CLI", async () => {
    const response = await dispatch(SET, {
      caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
    })
    expect(response.ok).toBe(false)
    expect(JSON.stringify(response)).toMatch(/the orca CLI on a paired computer/)
    expect(written).toEqual([])
  })

  it("lets an agent's repo.update without ghAccount go at once", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await cliCall(RENAME)
    expect(written).toEqual([RENAME.updates])
    expect(confirm).not.toHaveBeenCalled()
  })

  it('lets the Orca window, a paired window and a phone set it at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'desktop' } },
      {
        caller: { kind: 'paired-device', deviceId: 'window-1' },
        clientKind: 'runtime'
      },
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' },
        clientKind: 'mobile'
      }
    ] as const) {
      const response = await dispatch(SET, options)
      expect(response.ok, options.caller.deviceId ?? 'desktop').toBe(true)
    }
    expect(written).toHaveLength(3)
    expect(confirm).not.toHaveBeenCalled()
  })
})
