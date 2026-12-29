// BAD-1374: `orca pair` and `orca devices approve` from an agent wait for a person's yes in the app;
// a person's plain terminal gets the link at once. Through the real CLI handlers, the runtime socket
// with the host's owner token, the RPC admission and the pairing and device approval methods.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_DEVICE_APPROVAL_METHODS } from '../../runtime/rpc/methods/fork/fork-device-approval'
import { RuntimeClient } from '../../../cli/runtime/client'
import { PAIR_HANDLERS } from '../../../cli/server/pair'
import { FORK_DEVICE_APPROVAL_HANDLERS } from '../../../cli/fork/device-approval-handlers'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let out: string[]
let notices: { title: string; body: string }[]

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-pairing-person-'))
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...PAIRING_METHODS, ...FORK_DEVICE_APPROVAL_METHODS],
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  out = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => void out.push(line))
  notices = []
  setIdleRecoveryDesktopNotifier((title, body) => void notices.push({ title, body }))
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setIdleRecoveryDesktopNotifier(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const cli = (flags: [string, string | boolean][]) => ({
  client: new RuntimeClient(userDataPath, 10_000, null, null),
  flags: new Map<string, string | boolean>(flags),
  cwd: userDataPath,
  json: true
})

const pair = (...flags: [string, string | boolean][]) =>
  PAIR_HANDLERS.pair(cli([['address', '127.0.0.1'], ...flags]))

const linkPrinted = () => out.join('\n').includes('orca://')

describe('orca pair needs a person when an agent asks (BAD-1374)', () => {
  it('gives a person in a plain terminal pane the link at once, with one notice naming them', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_plain')
    await pair()
    expect(linkPrinted()).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toEqual({
      title: 'A pairing link was made',
      body: 'a person in terminal term_plain asked. Access link at 127.0.0.1.'
    })
  })

  it('refuses an agent on a host with no window to ask in, with a reason the agent can read', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    for (const flags of [[], [['grant-desktop-control', true]], [['mobile', true]]] as [
      string,
      string | boolean
    ][][]) {
      await expect(pair(...flags)).rejects.toThrow(
        /needs a person, and an agent \(its shell has CLAUDECODE set\) asked\. This host has no Orca window/
      )
    }
    expect(linkPrinted()).toBe(false)
    expect(notices).toHaveLength(0)
  })

  it("returns an agent's link only after the person allows it, and the notice says who asked", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const asks: PairingPersonAsk[] = []
    let allow: (yes: boolean) => void = () => {}
    setForkPairingPersonConfirm(
      (ask) =>
        new Promise<boolean>((resolve) => {
          asks.push(ask)
          allow = resolve
        })
    )
    const running = pair(['grant-desktop-control', true])
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    expect(asks[0]).toEqual({
      action: 'pair-desktop-control',
      askedBy: 'an agent (its shell has CODEX_THREAD_ID set)',
      detail: 'Access link with desktop control at 127.0.0.1.'
    })
    expect(linkPrinted()).toBe(false)
    allow(true)
    await running
    expect(linkPrinted()).toBe(true)
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0].body).toBe(
      'an agent (its shell has CODEX_THREAD_ID set) asked; you allowed it. Access link with desktop control at 127.0.0.1.'
    )
  })

  it('refuses when the person says no or does not answer in time, and closes the question', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
    setForkPairingPersonConfirm(async () => false)
    await expect(pair()).rejects.toThrow(/did not allow it in Orca/)
    let signal: AbortSignal | undefined
    setForkPairingPersonConfirm(
      (_ask, abort) => {
        signal = abort
        return new Promise<boolean>(() => {})
      },
      { waitMs: 50 }
    )
    await expect(pair()).rejects.toThrow(/did not allow it in Orca within 0 seconds/)
    expect(signal?.aborted).toBe(true)
    expect(linkPrinted()).toBe(false)
    expect(notices).toHaveLength(0)
  })

  it('asks the person when the terminal the CLI ran in hosts an agent, with no marker in its shell', async () => {
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_agent')
    vi.spyOn(runtime.parts.agents, 'getTerminalAgentStatus').mockImplementation(async (handle) => ({
      handle,
      isRunningAgent: handle === 'term_agent',
      status: 'working'
    }))
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await expect(pair()).rejects.toThrow(/the agent in terminal term_agent asked/)
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('orca devices approve needs a person when an agent asks (BAD-1374)', () => {
  const approve = (target: string) =>
    FORK_DEVICE_APPROVAL_HANDLERS['devices approve'](cli([['target', target]]))

  it('refuses an agent and lets a person approve, with one notice', async () => {
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Tablet'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    vi.stubEnv('ORCA_BOT_TOOLS_TOKEN', 'bot-token')
    await expect(approve(offer.deviceId)).rejects.toThrow(
      /approval of a waiting device needs a person, and an agent \(its shell has ORCA_BOT_TOOLS_TOKEN set\) asked/
    )
    expect(notices).toHaveLength(0)

    vi.stubEnv('ORCA_BOT_TOOLS_TOKEN', '')
    await approve(offer.deviceId)
    expect(out.join('\n')).toContain('Tablet')
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toEqual({
      title: 'A device was approved',
      body: 'a shell outside Orca asked. Device: Tablet.'
    })
  })
})
