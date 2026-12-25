// BAD-2126: the parts of a BrowserWindow the app's window registry and a question's wait use.
import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'

let nextId = 1

export class StandInWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), {
    id: nextId++,
    isDestroyed: () => false
  })

  constructor(private visible: boolean) {
    super()
  }

  isVisible = (): boolean => this.visible
  isDestroyed = (): boolean => false
  isFocused = (): boolean => false
  isMinimized = (): boolean => false
  focus = (): void => {}

  show(): void {
    this.visible = true
    this.emit('show')
  }

  showInactive(): void {
    this.show()
  }

  asWindow(): BrowserWindow {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry and the wait use only the members above.
    return this as unknown as BrowserWindow
  }
}
