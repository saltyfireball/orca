// BAD-1931: the title bar of a packaged Blackfish build reads Blackfish, not upstream's hardcoded
// "Orca". Upstream's own title sync (installWindowTitleStatusSync) runs over the real window
// registry with a main and a secondary window; only Electron's `app` is stood in, as packaged or
// as a dev run with its own name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronApp = vi.hoisted(() => ({ isPackaged: true, name: 'Orca Dev' }))
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronApp.isPackaged
    },
    getName: () => electronApp.name,
    getPath: () => '/tmp',
    getVersion: () => '1.0.0',
    on: vi.fn()
  }
}))

import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { installWindowTitleStatusSync } from '../window/window-title-status'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { withFlatParts } from './flat-runtime.test-fixture'

type FakeWindow = { title: string; setTitle(title: string): void }

let nextId = 1
function fakeWindow(): FakeWindow {
  const noop = (): void => {}
  const contents = { id: nextId++, on: noop, off: noop, once: noop, isDestroyed: () => false }
  // The parts of a BrowserWindow the registry and the title sync touch.
  const window = {
    title: '',
    setTitle(title: string) {
      window.title = title
    },
    webContents: contents,
    on: noop,
    off: noop,
    once: noop,
    isDestroyed: () => false,
    isFocused: () => false
  }
  return window
}

function fakeRuntime(secondaryTitle: string): OrcaRuntimeService {
  const unsubscribe = (): void => {}
  return withFlatParts({
    windowOwnership: {
      claimsSnapshot: () => ({ claims: [] }),
      describeWindowTitle: (key: string) => (key === MAIN_WINDOW_KEY ? '' : secondaryTitle),
      describeAllWindowTitles: () => [['repo-window', secondaryTitle]],
      onStateChanged: () => unsubscribe,
      hasSecondaryClaims: () => true,
      groups: { hasTabWindows: () => false },
      ownerOf: () => MAIN_WINDOW_KEY
    },
    environmentTitleNames: { watch: () => unsubscribe, get: () => undefined, refresh: () => {} },
    bots: { enabled: () => false, list: () => [] },
    onBotsWritten: () => unsubscribe,
    clientEvents: { on: () => unsubscribe }
  }) as unknown as OrcaRuntimeService
}

describe('the window title names the app (BAD-1931)', () => {
  let dispose: (() => void) | null = null
  let main: FakeWindow
  let repo: FakeWindow

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    main = fakeWindow()
    repo = fakeWindow()
    registerAppWindow(main as never, { kind: 'main', restore: 'none', windowKey: MAIN_WINDOW_KEY })
    registerAppWindow(repo as never, {
      kind: 'workspace',
      restore: 'window-list',
      windowKey: 'repo-window'
    })
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    resetAppWindowRegistryForTests()
  })

  it('a packaged build titles its windows Blackfish', () => {
    electronApp.isPackaged = true
    dispose = installWindowTitleStatusSync(fakeRuntime('demo-repo')).dispose
    expect(main.title).toBe('Blackfish')
    expect(repo.title).toBe('demo-repo — Blackfish')
  })

  it('a dev run keeps the name its identity gave the app', () => {
    electronApp.isPackaged = false
    electronApp.name = 'Orca Dev'
    dispose = installWindowTitleStatusSync(fakeRuntime('demo-repo')).dispose
    expect(main.title).toBe('Orca Dev')
    expect(repo.title).toBe('demo-repo — Orca Dev')
  })
})
