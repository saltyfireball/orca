// BAD-1969 (FORK.md "Screen share mode"): while the mode is on, the key-shaped runs and link secrets
// on a terminal's visible rows are covered with top-layer decorations whose own element is an opaque
// block over the cells. The cell colors alone are not enough: the renderer re-contrasts a cell's
// text against its background (minimumContrastRatio), so same-color text came out dark and
// readable. Display only: the buffer, a copy and the PTY are untouched. Decorations exist on the normal
// buffer only, so a full-screen program's alternate screen is not covered.
import type { IBufferLine, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import { findScreenShareSecrets } from '../../../../shared/fork/screen-share-secrets'
import { forkScreenShareOn, subscribeForkScreenShare } from './screen-share-mode'

export const SCREEN_SHARE_TERMINAL_COLOR = '#7f7f7f'

export const SCREEN_SHARE_TERMINAL_COVER_CLASS = 'fork-screen-share-cover'

/** The decoration's own element hides the run: an opaque block drawn above the terminal's text. */
function coverScreenShareElement(element: HTMLElement): void {
  element.classList.add(SCREEN_SHARE_TERMINAL_COVER_CLASS)
  element.style.backgroundColor = SCREEN_SHARE_TERMINAL_COLOR
  element.style.opacity = '1'
  element.style.pointerEvents = 'none'
}

/** One covered run: its absolute buffer row, first column and width in cells. */
export type ScreenShareTerminalRun = { row: number; x: number; width: number }

/** The row's text and, for each of its characters, the column it starts at. */
function rowText(line: IBufferLine, cols: number): { text: string; columns: number[] } {
  let text = ''
  const columns: number[] = []
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x)
    if (!cell || cell.getWidth() === 0) {
      continue
    }
    const chars = cell.getChars() || ' '
    for (let i = 0; i < chars.length; i++) {
      columns.push(x)
    }
    text += chars
  }
  return { text, columns }
}

/** The runs to cover on the rows `top` to `bottom` (absolute, inclusive). A wrapped line is read
 *  whole, so a key the terminal broke over two rows is covered on both. */
export function screenShareTerminalRuns(
  terminal: Terminal,
  top: number,
  bottom: number
): ScreenShareTerminalRun[] {
  const buffer = terminal.buffer.active
  const cols = terminal.cols
  const runs: ScreenShareTerminalRun[] = []
  let row = top
  while (row > 0 && buffer.getLine(row)?.isWrapped) {
    row--
  }
  while (row <= bottom && row < buffer.length) {
    const rows: number[] = []
    let text = ''
    const at: { row: number; x: number }[] = []
    do {
      const line = buffer.getLine(row)
      if (!line) {
        break
      }
      const part = rowText(line, cols)
      for (const x of part.columns) {
        at.push({ row, x })
      }
      text += part.text
      rows.push(row)
      row++
    } while (row < buffer.length && buffer.getLine(row)?.isWrapped)
    for (const { start, end } of findScreenShareSecrets(text)) {
      for (let i = start; i < end;) {
        const first = at[i]!
        let j = i
        while (j + 1 < end && at[j + 1]!.row === first.row) {
          j++
        }
        runs.push({ row: first.row, x: first.x, width: at[j]!.x - first.x + 1 })
        i = j + 1
      }
    }
  }
  return runs
}

/** Covers the secrets on `terminal`'s visible rows while the mode is on; follows output, scrolling
 *  and the switch. */
export function forkScreenShareTerminalMask(terminal: Terminal): IDisposable {
  // Disposing the marker disposes its decoration (xterm's decoration service). Disposing the
  // decoration and having it dispose its marker re-enters xterm's dispose on an opened terminal.
  let markers: IMarker[] = []
  let frame: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    for (const marker of markers) {
      marker.dispose()
    }
    markers = []
  }
  const paint = (): void => {
    frame = null
    clear()
    if (!forkScreenShareOn() || terminal.buffer.active.type !== 'normal') {
      return
    }
    const buffer = terminal.buffer.active
    const top = buffer.viewportY
    const cursorRow = buffer.baseY + buffer.cursorY
    for (const run of screenShareTerminalRuns(terminal, top, top + terminal.rows - 1)) {
      const marker = terminal.registerMarker(run.row - cursorRow)
      const decoration = terminal.registerDecoration({
        marker,
        x: run.x,
        width: run.width,
        backgroundColor: SCREEN_SHARE_TERMINAL_COLOR,
        foregroundColor: SCREEN_SHARE_TERMINAL_COLOR,
        layer: 'top'
      })
      decoration?.onRender(coverScreenShareElement)
      markers.push(marker)
    }
  }
  const schedule = (): void => {
    if (forkScreenShareOn()) {
      frame ??= setTimeout(paint, 50)
    }
  }
  const watched = [
    terminal.onWriteParsed(schedule),
    terminal.onScroll(schedule),
    terminal.onResize(schedule),
    terminal.buffer.onBufferChange(schedule)
  ]
  const unsubscribe = subscribeForkScreenShare(paint)
  paint()
  return {
    dispose: () => {
      unsubscribe()
      for (const listener of watched) {
        listener.dispose()
      }
      if (frame) {
        clearTimeout(frame)
      }
      clear()
    }
  }
}

/** Hook in terminal-pane-created-handler.ts: the pane's OSC 52 disposable also stops the mask. */
export function forkWithScreenShareMask(terminal: Terminal, disposable: IDisposable): IDisposable {
  const mask = forkScreenShareTerminalMask(terminal)
  return {
    dispose: () => {
      mask.dispose()
      disposable.dispose()
    }
  }
}
