// BAD-1870: what a paired client types over the terminal stream marks the pane unless a person's
// window or phone sent it. The streams (terminal.multiplex and terminal.subscribe) run through the
// dispatcher's real wrapper (forkPaneStarterCall) with the caller the admission would resolve, their
// real input frame handlers, the real sendTerminalStreamInput and the real runtime writer; the frame
// arrives as the transport delivers it, outside the call. The owner command then runs in a real shell
// registered as the pane, through the real runtime socket, forkRequireOwnerPerson and the walk.
// Also: a line an agent submits with a control key other than return (Ctrl-O) marks the pane.
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod, type RpcContext } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { handleMultiplexInputFrame } from '../../runtime/rpc/methods/terminal/terminal-multiplex-input-frame'
import { registerTerminalSubscribeBinaryControlFrames } from '../../runtime/rpc/methods/terminal/terminal-subscribe-binary-control-frames'
import { writePtyFromRuntimeController } from '../../ipc/pty/runtime/runtime-pty-write'
import {
  TerminalStreamOpcode,
  encodeTerminalStreamText,
  type TerminalStreamFrame
} from '../../../shared/terminal/stream/terminal-stream-protocol'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm } from './pairing-person-gate'
import { forkPaneStarterCall } from './pane-starter-judge'
import { forkWatchAgentTyping } from './terminal-agent-typed-methods'
import { forkPaneAgentTyped } from './terminal-agent-typed'
import { standInCliCall, standInPane, type StandInPane } from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'
// The transport hands a frame to its stream's handler from the socket, outside any call.
const fromTheSocket = AsyncLocalStorage.snapshot()

const METHODS = forkWatchAgentTyping([
  ...STATUS_METHODS,
  defineMethod({
    name: 'test.ownerOnly',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object(pairingCallerReportParams()),
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(ctx, 'resume-all', params, 'Test.')
      return { done: true }
    }
  }),
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object({ terminal: z.string(), text: z.string().optional() }),
    handler: async (params) => ({ send: { handle: params.terminal, accepted: true } })
  })
])

let userDataPath: string
let server: OrcaRuntimeRpcServer
let runtime: OrcaRuntimeService
const children: ChildProcess[] = []
const panes: string[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-stream-mark-'))
  runtime = new OrcaRuntimeService()
  // The pane's terminal handle is its pty id here; the runtime's send ends in its writer.
  vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads ptyId only.
    (handle: string) => ({ ptyId: handle }) as never
  )
  vi.spyOn(runtime.parts.views, 'getDriver').mockReturnValue({ kind: 'idle' } as never)
  vi.spyOn(runtime.parts.input, 'sendTerminal').mockImplementation(async (handle, action) => {
    writePtyFromRuntimeController({}, handle, action.text ?? '', 'driving')
    return { handle, accepted: true, bytesWritten: action.text?.length ?? 0 } as never
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: METHODS,
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const ptyId of panes.splice(0)) {
    unregisterPty(ptyId)
  }
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

function socket(): { endpoint: string; authToken: string } {
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  return { endpoint: transports[0]!.endpoint, authToken: authToken! }
}

/** A real shell registered as pane `ptyId`, where the owner command runs. */
function pane(ptyId: string): StandInPane {
  const { endpoint, authToken } = socket()
  const shell = standInPane(
    endpoint,
    { id: 'owner', authToken, method: 'test.ownerOnly', params: {} },
    children
  )
  registerPty({ ptyId, worktreeId: null, sessionId: null, paneKey: null, pid: shell.pid })
  panes.push(ptyId)
  return shell
}

// The callers the admission resolves for a paired socket: a client that claims no person, the
// person's paired window (it declares the person-approvals claim) and a phone.
const CLIENTS = {
  unclaimed: { caller: { kind: 'paired-device', deviceId: 'dev-1' }, clientKind: 'desktop' },
  window: {
    caller: { kind: 'paired-device', deviceId: 'dev-2' },
    clientKind: 'desktop',
    clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
  },
  phone: { caller: { kind: 'paired-device', deviceId: 'dev-3' }, clientKind: 'mobile' }
} as const

type Deliver = (text: string) => Promise<void>

/** Opens a stream as the dispatcher does and returns how the transport delivers an input frame. */
async function openStream(
  kind: 'multiplex' | 'subscribe',
  who: keyof typeof CLIENTS,
  ptyId: string
): Promise<Deliver> {
  let frameHandler: ((frame: TerminalStreamFrame) => void) | null = null
  let settled: Promise<unknown> = Promise.resolve()
  const ctx = {
    ...CLIENTS[who],
    runtime,
    registerBinaryStreamHandler: (
      _streamId: number,
      handler: (frame: TerminalStreamFrame) => void
    ) => {
      frameHandler = handler
      return () => {}
    }
  } as unknown as RpcContext
  const client = { id: `client-${who}`, type: who === 'phone' ? 'mobile' : 'desktop' } as const
  const stream = {
    streamId: 1,
    terminal: ptyId,
    ptyId,
    client,
    isMobile: who === 'phone',
    inputSessionId: null,
    unsequencedInputTail: Promise.resolve(),
    desktopClaimTail: Promise.resolve(true)
  }
  const handlers = {
    multiplex: async (_params: unknown, c: RpcContext) => {
      const state = { runtime, notifyStreamWriteUnavailable: () => {}, sendInputAck: () => {} }
      c.registerBinaryStreamHandler!(1, (frame) => {
        handleMultiplexInputFrame(state as never, {} as never, stream as never, frame)
        settled = stream.unsequencedInputTail
      })
    },
    subscribe: async (_params: unknown, c: RpcContext) => {
      registerTerminalSubscribeBinaryControlFrames(
        {
          params: { terminal: ptyId, client },
          runtime,
          registerBinaryStreamHandler: (
            id: number,
            handler: (frame: TerminalStreamFrame) => void
          ) =>
            c.registerBinaryStreamHandler!(id, (frame) => {
              handler(frame)
              settled = new Promise((resolve) => setTimeout(resolve, 20))
            }),
          ptyId,
          clientId: client.id,
          isMobile: who === 'phone',
          supportsDesktopViewportClaims: false,
          supportsWriteUnavailable: false
        } as never,
        1,
        'key',
        {
          isClosed: () => false,
          isBuffering: () => false,
          setRegisteredRemoteDesktopDriver: () => {},
          setPendingRemoteDesktopViewport: () => {},
          getDesktopClaimTail: () => Promise.resolve(true),
          setDesktopClaimTail: () => {},
          sendFrame: () => {}
        }
      )
    }
  }
  await forkPaneStarterCall(handlers[kind], {}, ctx)
  return async (text) => {
    fromTheSocket(() =>
      frameHandler!({
        opcode: TerminalStreamOpcode.Input,
        streamId: 1,
        seq: 0,
        payload: encodeTerminalStreamText(text)
      })
    )
    await settled
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix).each(['multiplex', 'subscribe'] as const)(
  'paired input over terminal.%s',
  (kind) => {
    it('an unclaimed paired client that types an owner command marks the pane, and the command asks a person', async () => {
      const shell = pane('pty-u')
      const type = await openStream(kind, 'unclaimed', 'pty-u')
      await type('orca resume-all\r')
      expect(await forkPaneAgentTyped('pty-u')).toMatch(/not a person/)
      const response = await shell.run()
      expect(response.ok).toBe(false)
      expect(refusal(response)).toMatch(/an Orca terminal where a caller that is not a person/)
    })

    it.each(['window', 'phone'] as const)(
      'the person on a paired %s leaves the pane unmarked and clears a mark',
      async (who) => {
        const shell = pane(`pty-${who}`)
        const agent = await openStream(kind, 'unclaimed', `pty-${who}`)
        const person = await openStream(kind, who, `pty-${who}`)
        await person('orca resume-all\r')
        expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
        await agent('x\r')
        expect((await shell.run()).ok).toBe(false)
        await person('ls')
        expect((await shell.run()).ok).toBe(false)
        await person('\r')
        expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
      }
    )

    it('an unclaimed client submitting with Ctrl-O marks the pane; keys that submit nothing do not', async () => {
      const shell = pane('pty-o')
      const type = await openStream(kind, 'unclaimed', 'pty-o')
      await type('orca resume')
      await type('\t')
      expect(await shell.run()).toMatchObject({ ok: true, result: { done: true } })
      await type('-all\x0f')
      expect((await shell.run()).ok).toBe(false)
    })
  }
)

describe.runIf(posix)('orca terminal send', () => {
  it('an agent whose send ends in Ctrl-O marks the pane', async () => {
    const shell = pane('pty-send')
    const { endpoint, authToken } = socket()
    const params = { terminal: 'pty-send', text: 'orca resume-all\x0f' }
    await standInCliCall('claude', endpoint, {
      id: 's',
      authToken,
      method: 'terminal.send',
      params
    })
    expect((await shell.run()).ok).toBe(false)
  })
})
