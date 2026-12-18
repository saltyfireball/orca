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
  ipcMain: { on: vi.fn(), removeAllListeners: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() }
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
import { PERSON_COPY_WINDOW_MS } from './android-clipboard-person'
import { forkCommandGuardAnswer } from '../command-guards/command-guards-live'

const SERIAL = 'emulator-5554'

function personTap(): void {
  const event = { sender: {} } as unknown as Electron.IpcMainEvent
  handleEmulatorScrcpyTouch(event, { deviceId: SERIAL, type: 'begin', x: 0.5, y: 0.5 })
  handleEmulatorScrcpyTouch(event, { deviceId: SERIAL, type: 'end', x: 0.5, y: 0.5 })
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

  // BAD-1958: adb an agent runs from its own shell, read by the terminal's PreToolUse hook.
  async function agentShell(command: string): Promise<void> {
    await forkCommandGuardAnswer(
      'claude',
      { payload: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } },
      { paneKey: 'tab:1', worktreeId: 'repo1::/nowhere', hookEventName: 'PreToolUse' },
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
})
