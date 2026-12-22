// BAD-2045 (FORK.md "Person-approval questions say who, what and why"): the question an agent's
// person-gated command waits on reaches the native dialog with its words and both buttons, on macOS
// and Windows, when the app's window is its parent. BAD-1950's Blackfish wrapper around
// dialog.showMessageBox copied any argument with a `title` property, the parent window too, into a
// plain object; Electron reads a first argument that is no window as the options, so the person saw
// an empty box with one OK. Here `orca environment update --force --reason` runs as an agent through
// the real CLI handler, the runtime socket, upstream's managedServer method and the gate, answered by
// the real dialog builder through the installed wrapper over a dialog that takes its arguments the
// way Electron's does.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as electron from 'electron'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { installForkNativeBrandText } from '../brand/fork-native-brand-text'
import { setForkBrandEnabled } from '../../../shared/fork/brand/fork-brand'
import { askPairingPerson } from './pairing-person-dialog'
import { setForkPairingPersonConfirm } from './pairing-person-gate'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { MANAGED_SERVER_METHODS } from '../../runtime/rpc/methods/host-management/managed-server'
import {
  registerManagedServerActions,
  type ManagedServerActions
} from '../../runtime/hosts/management/managed-server-actions-registry'
import { RuntimeClient } from '../../../cli/runtime/client'
import { MANAGED_SERVER_HANDLERS } from '../../../cli/hosts/managed-server'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'

type Shown = { window: unknown; options: MessageBoxOptions }

const box = vi.hoisted(() => ({
  shown: [] as Shown[],
  /** The label the person presses; an empty box offers only Electron's OK. */
  press: 'Allow'
}))

vi.mock('electron', () => {
  /** A window as Electron's are: a class instance whose `title` is an accessor. */
  class Window {
    get title(): string {
      return 'Blackfish'
    }
  }
  return {
    BaseWindow: Window,
    Notification: class {
      show(): void {}
    },
    dialog: {
      // Electron: a first argument that is not a window is the options, and the window is none.
      showMessageBox: async (
        window: unknown,
        options?: MessageBoxOptions
      ): Promise<MessageBoxReturnValue> => {
        const isWindow = window instanceof Window
        const shown = (isWindow ? options : window) as MessageBoxOptions
        box.shown.push({ window: isWindow ? window : null, options: shown })
        const buttons = shown.buttons?.length ? shown.buttons : ['OK']
        const index = buttons.indexOf(box.press)
        return { response: Math.max(0, index), checkboxChecked: false }
      },
      showErrorBox: () => {}
    }
  }
})

const SERVER = 'build-box'
const REASON = 'roll the build box to the new release'
const updated: boolean[] = []
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI reads only these fields.
const ACTIONS = {
  status: async () => ({ outcome: 'none' }),
  update: async (_server: string, force: boolean) => {
    updated.push(force)
    return { outcome: 'updated', environment: { name: SERVER }, activeVersion: '1.4.300' }
  }
} as unknown as ManagedServerActions

let userDataPath: string
let server: OrcaRuntimeRpcServer
let parent: unknown
const realPlatform = process.platform

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-person-native-dialog-'))
  registerManagedServerActions(ACTIONS)
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: [...STATUS_METHODS, ...MANAGED_SERVER_METHODS],
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('CLAUDECODE', '1')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  setForkBrandEnabled(true)
  installForkNativeBrandText()
  // As restart-guard's showMessageBox: the app's window, visible, is the dialog's parent.
  const window = new electron.BaseWindow()
  parent = window
  setForkPairingPersonConfirm((ask, signal) =>
    askPairingPerson((options) => electron.dialog.showMessageBox(window, options), ask, signal)
  )
  box.shown.length = 0
  updated.length = 0
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  setForkPairingPersonConfirm(null)
  setForkBrandEnabled(false)
  registerManagedServerActions(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const update = () =>
  MANAGED_SERVER_HANDLERS['environment update']!({
    client: new RuntimeClient(userDataPath, 10_000, null, null),
    flags: new Map<string, string | boolean>([
      ['environment', SERVER],
      ['force', true],
      ['reason', REASON]
    ]),
    cwd: userDataPath,
    json: true
  })

function onlyShown(): Shown {
  expect(box.shown).toHaveLength(1)
  return box.shown[0]!
}

describe.each(['darwin', 'win32'] as const)('on %s', (platform) => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
  })

  it("the window-parented question says who asks, what and why, with Allow and Don't Allow", async () => {
    box.press = 'Allow'
    await update()
    const { window, options } = onlyShown()
    expect(window).toBe(parent)
    expect(options.title).toBe('An agent asks to change your controls')
    expect(options.message).toMatch(/^An agent \(its shell has CLAUDECODE set\) wants to /)
    expect(`${options.message}\n${options.detail}`).toContain(SERVER)
    expect(options.detail).toContain(
      `Reason given (the agent's own words, not checked by Blackfish): "${REASON}"`
    )
    expect(options.buttons).toEqual(["Don't Allow", 'Allow'])
    expect(options.defaultId).toBe(0)
    expect(options.cancelId).toBe(0)
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(updated).toEqual([true])
  })

  it("Don't Allow refuses and the server is not touched", async () => {
    box.press = "Don't Allow"
    await expect(update()).rejects.toThrow(/needs a person/)
    expect(onlyShown().options.buttons).toEqual(["Don't Allow", 'Allow'])
    expect(updated).toEqual([])
  })

  it('a box that lost its options refuses on its lone OK', async () => {
    setForkPairingPersonConfirm((ask, signal) =>
      askPairingPerson(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the failure under test passes no window and no options.
        () => electron.dialog.showMessageBox({} as never),
        ask,
        signal
      )
    )
    box.press = 'OK'
    await expect(update()).rejects.toThrow(/needs a person/)
    expect(onlyShown().options.buttons ?? []).toEqual([])
    expect(updated).toEqual([])
  })
})
