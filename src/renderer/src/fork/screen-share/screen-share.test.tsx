// @vitest-environment happy-dom
// BAD-1969: screen share mode. The switch marks the root and paints the window's text secrets
// (a chat's key, a pairing link's code) through the highlight registry, and stops when turned off;
// pairing QR codes carry the attribute the mode's CSS blurs; a terminal's visible secrets are
// covered with opaque decoration blocks on a real xterm terminal, and only while the mode is on.
import { act, cleanup, render } from '@testing-library/react'
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ForkScreenShareHost } from './ForkScreenShareHost'
import { SCREEN_SHARE_HIGHLIGHT } from './screen-share-highlights'
import {
  forkScreenShareOn,
  SCREEN_SHARE_ROOT_ATTRIBUTE,
  setForkScreenShare
} from './screen-share-mode'
import {
  forkScreenShareTerminalMask,
  SCREEN_SHARE_TERMINAL_COLOR,
  SCREEN_SHARE_TERMINAL_COVER_CLASS,
  screenShareTerminalRuns
} from './screen-share-terminal'
import { ConnectorQrFrame } from '../../components/bots/connectors/ConnectorQrStep'

const KEY = `sk-ant-api03-${'Xy9_'.repeat(11)}`
const PAIRING = 'orca://pair?code=eyJ2IjoxLCJrIjoiYWJjIn0'

type Painted = { name: string; ranges: Range[] }
let painted: Map<string, Painted>

beforeEach(() => {
  painted = new Map()
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    }
  )
  vi.stubGlobal('CSS', {
    highlights: {
      set: (name: string, value: { ranges: Range[] }) =>
        painted.set(name, { name, ranges: value.ranges }),
      delete: (name: string) => painted.delete(name)
    }
  })
})

afterEach(() => {
  act(() => setForkScreenShare(false))
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('screen share mode in the window', () => {
  it("paints a chat's key and a pairing link's code while on, and stops when off", () => {
    render(
      <div>
        <p>Use {KEY} for the deploy.</p>
        <span>{PAIRING}</span>
        <p>Nothing secret here at all.</p>
        <ForkScreenShareHost />
      </div>
    )
    expect(painted.has(SCREEN_SHARE_HIGHLIGHT)).toBe(false)
    act(() => setForkScreenShare(true))
    expect(forkScreenShareOn()).toBe(true)
    expect(document.documentElement.hasAttribute(SCREEN_SHARE_ROOT_ATTRIBUTE)).toBe(true)
    const ranges = painted.get(SCREEN_SHARE_HIGHLIGHT)?.ranges.map((range) => range.toString())
    expect(ranges).toEqual([KEY, 'eyJ2IjoxLCJrIjoiYWJjIn0'])
    expect(document.body.textContent).toContain('Screen share mode')
    act(() => setForkScreenShare(false))
    expect(painted.has(SCREEN_SHARE_HIGHLIGHT)).toBe(false)
    expect(document.documentElement.hasAttribute(SCREEN_SHARE_ROOT_ATTRIBUTE)).toBe(false)
  })

  it('paints text that arrives after the mode is on', async () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <div>
        <p>Waiting for output.</p>
        <ForkScreenShareHost />
      </div>
    )
    act(() => setForkScreenShare(true))
    expect(painted.get(SCREEN_SHARE_HIGHLIGHT)?.ranges).toEqual([])
    rerender(
      <div>
        <p>Here is the key {KEY} you asked for.</p>
        <ForkScreenShareHost />
      </div>
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(painted.get(SCREEN_SHARE_HIGHLIGHT)?.ranges.map(String)).toEqual([KEY])
  })

  it("marks a connector's pairing QR code for the mode's blur", () => {
    const { container } = render(<ConnectorQrFrame value={null} label="Scan to pair" />)
    expect(container.querySelector('[data-fork-screen-share-hide]')).not.toBeNull()
  })
})

describe('screen share mode in a terminal', () => {
  const write = (terminal: Terminal, data: string) =>
    new Promise<void>((resolve) => terminal.write(data, resolve))

  it('finds a key on a row and one the terminal wrapped over two rows', async () => {
    const terminal = new Terminal({ cols: 40, rows: 6, allowProposedApi: true })
    await write(terminal, `token: ${KEY}\r\nplain line\r\n`)
    const runs = screenShareTerminalRuns(terminal, 0, 5)
    // The 57-character key starts at column 7 and wraps at 40 columns.
    expect(runs).toEqual([
      { row: 0, x: 7, width: 33 },
      { row: 1, x: 0, width: KEY.length - 33 }
    ])
    terminal.dispose()
  })

  // The mask paints 50 ms after output; real timers, as xterm's own write queue runs on them.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 120))

  it('covers the visible secrets only while the mode is on, in one color', async () => {
    const terminal = new Terminal({ cols: 80, rows: 6, allowProposedApi: true })
    const registered = vi.spyOn(terminal, 'registerDecoration')
    const mask = forkScreenShareTerminalMask(terminal)
    await write(terminal, `export KEY=${KEY}\r\n`)
    await settle()
    expect(registered).not.toHaveBeenCalled()
    setForkScreenShare(true)
    expect(registered).toHaveBeenCalledTimes(1)
    expect(registered.mock.calls[0]![0]).toMatchObject({
      x: 11,
      width: KEY.length,
      backgroundColor: SCREEN_SHARE_TERMINAL_COLOR,
      foregroundColor: SCREEN_SHARE_TERMINAL_COLOR
    })
    const decoration = registered.mock.results[0]!.value as { isDisposed: boolean }
    await write(terminal, `again ${PAIRING}\r\n`)
    await settle()
    expect(registered).toHaveBeenCalledTimes(3)
    setForkScreenShare(false)
    expect(decoration.isDisposed).toBe(true)
    mask.dispose()
    terminal.dispose()
  })

  // The live check found same-color cells still readable: the renderer re-contrasts a cell's text
  // (minimumContrastRatio), so the cover must be the decoration's own opaque element over the text.
  it('draws an opaque block over the key on an opened terminal, gone when the mode is off', async () => {
    // The window tests' CSS highlight stub is not the CSS object xterm reads when it opens.
    vi.unstubAllGlobals()
    // happy-dom has no 2D canvas; xterm's DOM renderer only measures a character with it.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      measureText: () => ({ width: 8 })
    } as unknown as CanvasRenderingContext2D)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const terminal = new Terminal({
      cols: 80,
      rows: 6,
      allowProposedApi: true,
      minimumContrastRatio: 7
    })
    terminal.open(host)
    const mask = forkScreenShareTerminalMask(terminal)
    await write(terminal, `export KEY=${KEY}\r\n`)
    setForkScreenShare(true)
    await settle()
    const covers = () => [
      ...host.querySelectorAll<HTMLElement>(`.${SCREEN_SHARE_TERMINAL_COVER_CLASS}`)
    ]
    await vi.waitFor(() => expect(covers()).toHaveLength(1), { timeout: 2000 })
    const cover = covers()[0]!
    expect(cover.classList.contains('xterm-decoration-top-layer')).toBe(true)
    expect(cover.closest('.xterm-screen')).not.toBeNull()
    expect(cover.style.backgroundColor.replace(/\s/g, '')).toMatch(
      /^(#7f7f7f|rgb\(127,127,127\))$/i
    )
    expect(cover.style.opacity).toBe('1')
    expect(cover.style.display).not.toBe('none')
    setForkScreenShare(false)
    expect(covers()).toHaveLength(0)
    mask.dispose()
    terminal.dispose()
    host.remove()
    vi.restoreAllMocks()
  })
})

describe('screen share mode hooks in stock files', () => {
  // A merge that drops one of these leaves the mode off there with no other test failing.
  it('the terminal pane, the root hosts, the palette and the pairing QR codes call the mode', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const root = join(__dirname, '../../../../..')
    const read = (file: string) => readFileSync(join(root, file), 'utf8')
    expect(
      read('src/renderer/src/components/terminal-pane/mounting/terminal-pane-created-handler.ts')
    ).toContain('forkWithScreenShareMask(pane.terminal, osc52Disposable)')
    expect(read('src/renderer/src/fork/ForkRootHosts.tsx')).toContain('<ForkScreenShareHost />')
    expect(read('src/renderer/src/components/cmd-j/quick-actions.ts')).toContain(
      '...getForkScreenShareQuickActions()'
    )
    for (const file of [
      'src/renderer/src/components/settings/mobile/pairing/MobilePairingQrSection.tsx',
      'src/renderer/src/components/mobile/MobileHeroPairingStep.tsx',
      'src/renderer/src/components/bots/connectors/ConnectorQrStep.tsx'
    ]) {
      expect(read(file), file).toContain('data-fork-screen-share-hide')
    }
  })
})
