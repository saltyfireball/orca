// BAD-1727: `orca pair mobile` opens Settings > Mobile, which generates a phone pairing QR as it
// opens. An agent's open waits for a person (any harness: its marker, or since BAD-1731 the agent
// program above the CLI); a person's goes at once. With --target-host the paired server's phone link
// method waits for a person when the orca CLI asks it by hand; the paired window goes at once.
// Through the real CLI handler, the runtime socket, its admission and the methods.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { DESKTOP_WINDOW_METHODS } from '../../runtime/rpc/methods/host-management/desktop-window'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { sendRequest } from '../../runtime/rpc/server/runtime-rpc-test-harness'
import { setMobilePairingUiOpener } from '../../window/activation/background-window-open'
import { RuntimeClient } from '../../../cli/runtime/client'
import { PAIR_HANDLERS } from '../../../cli/server/pair'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD } from '../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let opened: (string | undefined)[]
const children: ChildProcess[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-pair-mobile-'))
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...DESKTOP_WINDOW_METHODS],
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  opened = []
  setMobilePairingUiOpener((environmentId) => {
    opened.push(environmentId)
    return true
  })
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const pairMobile = (targetHost?: string) =>
  PAIR_HANDLERS['pair mobile']({
    client: new RuntimeClient(userDataPath, 10_000, null, null),
    flags: new Map<string, string | boolean>(targetHost ? [['target-host', targetHost]] : []),
    cwd: userDataPath,
    json: true
  })

describe('orca pair mobile needs a person when an agent runs it (BAD-1727)', () => {
  it('refuses a Codex pane with no window to ask in, and opens nothing', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(pairMobile()).rejects.toThrow(
      /Refused: a phone pairing code needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked/
    )
    expect(opened).toEqual([])
  })

  it('opens Settings > Mobile for an agent only after the person allows it, with --target-host', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    await expect(pairMobile('build-box')).rejects.toThrow(/did not allow it/)
    expect(opened).toEqual([])
    allow = true
    await pairMobile('build-box')
    expect(opened).toEqual(['build-box'])
    expect(asks.map((ask) => ask.action)).toEqual(['pair-mobile', 'pair-mobile'])
    expect(asks[0]!.detail).toBe(
      'Phone pairing: Settings > Mobile opens and shows a pairing QR for build-box.'
    )
  })

  it("opens at once from a person's plain shell", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await pairMobile()
    expect(opened).toEqual([undefined])
    expect(confirm).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'linux' || process.platform === 'darwin')(
    'refuses a Codex agent that cleared its markers (its process tree)',
    async () => {
      const codex = spawn('bash', ['-c', "exec -a codex bash -c 'sleep 60; :'"], {
        stdio: 'ignore'
      })
      children.push(codex)
      let cliPid = 0
      await vi.waitFor(() => {
        cliPid = Number(execFileSync('pgrep', ['-P', String(codex.pid)], { encoding: 'utf8' }))
        expect(cliPid).toBeGreaterThan(1)
      })
      const { transports, authToken } = readRuntimeMetadata(userDataPath)!
      const response = await sendRequest(transports[0]!.endpoint, {
        id: 'req-1',
        authToken,
        method: 'desktop.openMobilePairing',
        params: {},
        callerProcessId: cliPid
      })
      expect(JSON.stringify(response)).toMatch(
        /needs a person, and an agent \(the orca CLI runs under codex/
      )
      expect(opened).toEqual([])
    }
  )

  it("holds the paired server's phone link for a paired computer's orca CLI, not its window", async () => {
    const created: unknown[] = []
    const offers = {
      create: async (params: unknown) => {
        created.push(params)
        return { available: false as const, reason: 'test', guidance: 'test' }
      },
      listMobile: () => [],
      revokeMobile: () => ({ revoked: false })
    }
    const dispatch = (caller: { kind: 'paired-device'; deviceId: string; agent?: true }) =>
      new RpcDispatcher({ runtime, methods: PAIRING_METHODS }).dispatch(
        {
          id: '1',
          authToken: 'owner',
          method: PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
          params: { connectionMode: 'automatic' }
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only create.
        { caller, clientKind: 'runtime', pairedDesktopMobileOffers: offers as never }
      )
    const agent = await dispatch({ kind: 'paired-device', deviceId: 'desk-1', agent: true })
    expect(JSON.stringify(agent)).toMatch(
      /needs a person, and the orca CLI on a paired computer, calling the phone pairing RPC directly/
    )
    expect(created).toEqual([])
    const window = await dispatch({ kind: 'paired-device', deviceId: 'desk-1' })
    expect(window.ok).toBe(true)
    expect(created).toHaveLength(1)
  })
})
