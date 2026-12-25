// BAD-2126: on macOS a message box with no parent window stops the whole app until someone answers,
// so a question nobody's click opened waits for a visible window there. Only Electron's box and the
// window are stood in; the window registry is the app's own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const showMessageBox = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: { showMessageBox } }))

import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { StandInWindow } from './app-window.test-fixture'
import { showUnpromptedMessageBox } from './unprompted-question'

const QUESTION = { message: 'Made-up question?', buttons: ['No', 'Yes'], cancelId: 0 }
const YES = { response: 1, checkboxChecked: false }
const NOBODY = { response: 0, checkboxChecked: false, unanswered: true }
const realPlatform = process.platform

const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value })
const settle = () => new Promise((resolve) => setImmediate(resolve))

function openWindow(visible: boolean): StandInWindow {
  const window = new StandInWindow(visible)
  registerAppWindow(window.asWindow(), { kind: 'main', restore: 'own' })
  return window
}

beforeEach(() => {
  showMessageBox.mockReset().mockResolvedValue(YES)
  onPlatform('darwin')
})
afterEach(() => {
  onPlatform(realPlatform)
  resetAppWindowRegistryForTests()
})

describe('a question nobody opened, on macOS', () => {
  it('waits for a hidden window to show and is a sheet on it', async () => {
    const window = openWindow(false)
    const listening = window.listenerCount('focus')
    const answer = showUnpromptedMessageBox(QUESTION)
    await settle()
    expect(showMessageBox).not.toHaveBeenCalled()
    window.show()
    expect(await answer).toEqual(YES)
    expect(showMessageBox.mock.calls).toEqual([[window, QUESTION]])
    expect(window.listenerCount('focus')).toBe(listening)
  })

  it('waits for a window that is not open yet', async () => {
    const answer = showUnpromptedMessageBox(QUESTION)
    await settle()
    expect(showMessageBox).not.toHaveBeenCalled()
    const window = openWindow(false)
    window.show()
    expect(await answer).toEqual(YES)
    expect(showMessageBox.mock.calls).toEqual([[window, QUESTION]])
  })

  it('never opens once its wait is called off', async () => {
    const window = openWindow(false)
    const wait = new AbortController()
    const answer = showUnpromptedMessageBox({ ...QUESTION, signal: wait.signal })
    wait.abort()
    expect(await answer).toEqual(NOBODY)
    window.show()
    await settle()
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('is unanswered when its window closes under it', async () => {
    const window = openWindow(true)
    // Electron ends the sheet of a closing window with the cancel button.
    showMessageBox.mockImplementation(async () => {
      window.emit('close')
      return { response: 0, checkboxChecked: false }
    })
    expect(await showUnpromptedMessageBox(QUESTION)).toEqual(NOBODY)
  })
})

it.each(['linux', 'win32'] as const)(
  'opens at once on %s, where a box with no parent blocks nothing',
  async (platform) => {
    onPlatform(platform)
    openWindow(false)
    expect(await showUnpromptedMessageBox(QUESTION)).toEqual(YES)
    expect(showMessageBox.mock.calls).toEqual([[QUESTION]])
  }
)
