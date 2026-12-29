import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScrcpyClipboardDelivery } from '../../emulator/android/scrcpy-device-clipboard'

// BAD-1912: through the real stream starter, the pane's touch IPC handler and the agent's device
// input, a device copy reaches the host clipboard only right after a person's own pane input.

const started = vi.hoisted(() => ({
  onClipboard: null as ScrcpyClipboardDelivery | null,
  sent: 0
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: (sender: unknown) => (sender ? {} : null) },
  ipcMain: {
    on: vi.fn(),
    removeAllListeners: vi.fn(),
    handle: vi.fn(),
    removeHandler: vi.fn()
  }
}))

vi.mock('../../emulator/android/scrcpy-stream-session', () => ({
  ScrcpyStreamSession: {
    start: async (_options: unknown, callbacks: { onClipboard?: ScrcpyClipboardDelivery }) => {
      started.onClipboard = callbacks.onClipboard ?? null
      return {
        close: () => {},
        videoSize: () => ({ width: 1080, height: 1920 }),
        sendControl: () => {
          started.sent += 1
          return true
        }
      }
    }
  }
}))

import { startAndroidStreamSession } from '../../emulator/android/android-stream-session-starter'
import { setAndroidHostClipboard } from '../../emulator/android/android-host-clipboard'
import { AndroidDeviceInput } from '../../emulator/android/android-device-input'
import { handleEmulatorScrcpyTouch } from '../../ipc/emulator/emulator-scrcpy-touch'
import { scrcpyVideoRegistry } from '../../emulator/scrcpy-video-registry'
import {
  PERSON_COPY_WINDOW_MS,
  forkNotePersonDeviceInput,
  forkPersonCopyAllowed
} from './android-clipboard-person'
import { AndroidEmulatorBackend } from '../../emulator/backends/android-emulator-backend'
import { forkCommandGuardAnswer } from '../command-guards/command-guards-live'
import { installForkAdbCallShim, resetForkAdbCallShim } from './adb-call-shim'
import { prependOrcaCliDirToChildPath } from '../../cli/launchers/orca-cli-child-path'
import { codexAcquisitionNotificationHandler } from '../../codex/structured/acquisition/codex-structured-acquisition-notification'
import { ORCA_CLI_POSIX_PATH_RESTORE } from '../../../shared/shell/launch/orca-cli-shell-path'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SERIAL = 'emulator-5554'

function personTap(): void {
  const event = { sender: {} } as unknown as Electron.IpcMainEvent
  handleEmulatorScrcpyTouch(event, {
    deviceId: SERIAL,
    type: 'begin',
    x: 0.5,
    y: 0.5
  })
  handleEmulatorScrcpyTouch(event, {
    deviceId: SERIAL,
    type: 'end',
    x: 0.5,
    y: 0.5
  })
}

function agentInput(): AndroidDeviceInput {
  return new AndroidDeviceInput({
    runner: vi.fn(),
    sdk: () => ({ adb: 'adb' }) as never,
    resolveSerial: async (id) => id,
    sleep: async () => {}
  })
}

async function deviceCopies(text: string): Promise<boolean> {
  const result = started.onClipboard?.(text)
  return result === false || result === undefined ? false : await result
}

describe('Android device clipboard reaches the host only after a person', () => {
  const written: string[] = []
  let enabled = true
  let handle: { close: () => void } | null = null

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    written.length = 0
    enabled = true
    started.sent = 0
    setAndroidHostClipboard({
      enabled: () => enabled,
      write: async (text) => {
        written.push(text)
        return true
      }
    })
    const session = await startAndroidStreamSession({
      runner: vi.fn(),
      sdk: { adb: 'adb' } as never,
      serial: SERIAL,
      jarPath: '/nowhere/scrcpy-server'
    })
    handle = session.handle
    // A pane shows the device.
    scrcpyVideoRegistry.subscribe(SERIAL, () => {})
  })

  afterEach(() => {
    handle?.close()
    setAndroidHostClipboard(null)
    vi.useRealTimers()
  })

  it('writes a copy that follows a person tapping in the pane', async () => {
    personTap()
    expect(started.sent).toBeGreaterThan(0)
    expect(await deviceCopies('person text')).toBe(true)
    expect(written).toEqual(['person text'])
  })

  it('drops a copy that follows an agent tap, even while a person watches', async () => {
    await agentInput().tap(SERIAL, 10, 10)
    expect(started.sent).toBeGreaterThan(0)
    expect(await deviceCopies('agent text')).toBe(false)
    expect(written).toEqual([])
  })

  it('drops a copy when an agent acts after the person', async () => {
    personTap()
    await agentInput().type(SERIAL, 'hello')
    expect(await deviceCopies('agent text')).toBe(false)
    expect(written).toEqual([])
  })

  it('drops a copy with no input at all, and one long after the person', async () => {
    expect(await deviceCopies('unprompted')).toBe(false)
    personTap()
    vi.setSystemTime(Date.now() + PERSON_COPY_WINDOW_MS + 1)
    expect(await deviceCopies('late')).toBe(false)
    expect(written).toEqual([])
  })

  it('still honours the setting being off for a person', async () => {
    enabled = false
    personTap()
    expect(await deviceCopies('person text')).toBe(false)
    expect(written).toEqual([])
  })

  // BAD-2139: a new backend command must be put in one of these lists.
  const ACTS: Record<string, readonly unknown[]> = {
    tap: [10, 10],
    gesture: [[{ type: 'begin', x: 0.5, y: 0.5 }], null],
    type: ['hello'],
    key: ['enter'],
    button: ['shake'],
    rotate: ['landscape_left'],
    exec: ['shell true'],
    addFile: ['/nowhere/a.png'],
    installApp: ['/nowhere/a.apk'],
    launchApp: ['com.example.app'],
    setPermission: ['grant', 'com.example.app', 'android.permission.CAMERA'],
    openUrl: ['https://example.com/']
  }
  const LEAVES_THE_SCREEN_ALONE = [
    'isSupportedOnHost',
    'checkAvailability',
    'listDevices',
    'listRunningDeviceIds',
    'ownsDevice',
    'resolveDeviceId',
    'startSession',
    'stopHelperForDevice',
    'shutdownDevice',
    'shutdownDevicesBootedByOrca',
    'isSessionReusable',
    'screenshot',
    'accessibilityTree',
    'logcat',
    'ensureBooted',
    // Private helpers of the methods above.
    'withSerial',
    'withActingSerial',
    'actingSerial',
    'requireSdk'
  ]

  it('closes the window on every backend command that acts on the device', async () => {
    const methods = Object.getOwnPropertyNames(AndroidEmulatorBackend.prototype)
    expect(methods.filter((name) => name !== 'constructor').sort()).toEqual(
      [...Object.keys(ACTS), ...LEAVES_THE_SCREEN_ALONE].sort()
    )
    const backend = new AndroidEmulatorBackend({
      sdk: { adb: 'adb' } as never,
      sleep: async () => {},
      runner: async (_binary, args) => ({
        stdout: args[0] === 'devices' ? `List of devices attached\n${SERIAL}\tdevice\n` : '',
        stderr: '',
        code: 0
      })
    })
    for (const [name, args] of Object.entries(ACTS)) {
      forkNotePersonDeviceInput(SERIAL)
      expect(forkPersonCopyAllowed(SERIAL)).toBe(true)
      // Some fail on this stand-in device; the window must be closed before they act.
      await Promise.resolve(
        Reflect.apply(Reflect.get(backend, name), backend, [SERIAL, ...args])
      ).catch(() => {})
      expect(forkPersonCopyAllowed(SERIAL), name).toBe(false)
    }
  })

  it('drops a copy that follows an opened link or a shake, and keeps the next person copy', async () => {
    const backend = new AndroidEmulatorBackend({
      sdk: { adb: 'adb' } as never,
      sleep: async () => {},
      runner: async (_binary, args) => ({
        stdout: args[0] === 'devices' ? `List of devices attached\n${SERIAL}\tdevice\n` : '',
        stderr: '',
        code: 0
      })
    })
    personTap()
    await backend.openUrl(SERIAL, 'https://example.com/')
    expect(await deviceCopies('agent text')).toBe(false)
    personTap()
    await backend.button(SERIAL, 'shake').catch(() => {})
    expect(await deviceCopies('agent text')).toBe(false)
    personTap()
    expect(await deviceCopies('person text')).toBe(true)
    expect(written).toEqual(['person text'])
  })

  // BAD-1958: adb an agent runs from its own shell, read by the terminal's PreToolUse hook.
  async function agentShell(command: string): Promise<void> {
    await forkCommandGuardAnswer(
      'claude',
      {
        payload: {
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command }
        }
      },
      {
        paneKey: 'tab:1',
        worktreeId: 'repo1::/nowhere',
        hookEventName: 'PreToolUse'
      },
      false
    )
  }

  it('drops a copy when the agent shell drives the device with adb after the person', async () => {
    for (const command of [
      `adb -s ${SERIAL} shell input text agent`,
      'adb shell am broadcast -a clipper.set',
      `cd /tmp && ANDROID_SERIAL=${SERIAL} adb -d shell input tap 1 1`,
      `bash -c "adb -s ${SERIAL} shell input keyevent 279"`
    ]) {
      personTap()
      await agentShell(command)
      expect(await deviceCopies('agent text'), command).toBe(false)
    }
    expect(written).toEqual([])
  })

  it('keeps a person copy when the agent shell drives another device or no adb', async () => {
    personTap()
    await agentShell('adb -s emulator-5556 shell input text other && echo adb && ls')
    expect(await deviceCopies('person text')).toBe(true)
    expect(written).toEqual(['person text'])
  })

  // BAD-1997: adb a script runs, through Orca's PATH shim, and adb in a Codex chat's command.
  describe.skipIf(process.platform === 'win32')('adb the command guard does not read', () => {
    let root = ''
    let sdk = ''
    let env: Record<string, string> = {}

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'orca-adb-shim-'))
      sdk = join(root, 'sdk')
      // A stand-in for the SDK's adb: records its arguments and the PATH it was given.
      spawnSync('mkdir', ['-p', sdk])
      writeFileSync(
        join(sdk, 'adb'),
        `#!/bin/sh\necho "$*|$PATH" >> ${JSON.stringify(join(root, 'ran'))}\n`,
        { mode: 0o755 }
      )
      expect(installForkAdbCallShim(join(root, 'userData'), 'linux')).not.toBeNull()
      env = { PATH: `${sdk}:/usr/bin:/bin` }
      prependOrcaCliDirToChildPath(env, {
        isPackaged: true,
        userDataPath: join(root, 'userData'),
        resourcesPath: null,
        platform: 'linux'
      })
      writeFileSync(join(root, 'clip.sh'), '#!/bin/sh\nadb "$@" shell input keyevent 279\n')
    })

    afterEach(() => {
      resetForkAdbCallShim()
      rmSync(root, { recursive: true, force: true })
    })

    function script(...args: string[]): void {
      const run = spawnSync('sh', ['./clip.sh', ...args], { cwd: root, env })
      expect(run.status, String(run.stderr)).toBe(0)
    }

    it('drops a copy after a script the agent runs calls adb for this device or every device', async () => {
      for (const args of [['-s', SERIAL], [], ['-d'], ['-s', SERIAL, '-e']]) {
        personTap()
        script(...args)
        expect(await deviceCopies('agent text'), args.join(' ')).toBe(false)
      }
      expect(written).toEqual([])
      const ran = readFileSync(join(root, 'ran'), 'utf8').trim().split('\n')
      expect(ran[0]).toBe(`-s ${SERIAL} shell input keyevent 279|${sdk}:/usr/bin:/bin`)
    })

    it('keeps a person copy after a script drives another device, and adb before the tap', async () => {
      script('-s', 'emulator-5556')
      env.ANDROID_SERIAL = 'emulator-5558'
      script()
      vi.setSystemTime(Date.now() + 2_000)
      personTap()
      expect(await deviceCopies('person text')).toBe(true)
      expect(written).toEqual(['person text'])
    })

    it('puts the shim back ahead of an adb a login profile put first', () => {
      const restored = spawnSync(
        'sh',
        ['-c', `PATH=${sdk}:$PATH\n${ORCA_CLI_POSIX_PATH_RESTORE}\ncommand -v adb`],
        { env }
      )
      expect(String(restored.stdout).trim()).toBe(
        join(root, 'userData', 'fork-adb-shim', 'bin', 'adb')
      )
    })

    it('drops a copy after a Codex chat runs adb, read from its item/started', async () => {
      const handle = codexAcquisitionNotificationHandler({
        acquisition: { connection: null } as never,
        sessionId: 'chat-1',
        dispatchEchoes: {
          latestSequence: () => 0,
          observeStatus: () => {}
        } as never,
        primaryThreadId: () => null,
        notificationRetries: { handle: () => {} } as never,
        deliver: () => {},
        now: () => Date.now()
      })
      personTap()
      handle('item/started', {
        item: {
          type: 'commandExecution',
          id: 'x',
          command: "/bin/zsh -lc 'adb shell input text hi'"
        }
      })
      expect(await deviceCopies('agent text')).toBe(false)
      personTap()
      handle('item/started', {
        item: {
          type: 'commandExecution',
          id: 'y',
          command: "/bin/zsh -lc 'ls -la'"
        }
      })
      expect(await deviceCopies('person text')).toBe(true)
      expect(written).toEqual(['person text'])
    })
  })
})
