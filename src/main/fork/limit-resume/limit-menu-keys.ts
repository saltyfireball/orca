// Limit resume (FORK.md, BAD-2393): with its own automatic continue off, Claude asks "What do you
// want to do?" at a usage limit. Keys pressed in that menu leave no draft, so they do not hold the
// resume as typing does. Each key is judged on the screen it is pressed on; one that cannot be
// judged counts as typed. Keep electron out of this file.
import { BoundedMap } from '#shared/collections/bounded-map'
import type { ForkRuntimeParts } from '../runtime-parts'
import { showsOpenClaudeMenu } from '../../runtime/terminal/wait/claude-open-menu'

export type LimitMenuRuntime = ForkRuntimeParts<{
  records: 'terminalRunFacts'
  screens: 'terminalScreens'
}>

const MENU_TITLE = /^\s*What do you want to do\?/
const MENU_CHOICE = /\d\. Stop and wait for limit to reset/
/** Arrows, Enter and Esc: they add no text, for a pane whose screen main cannot read at once. */
// oxlint-disable-next-line no-control-regex -- terminal keys start with ESC
const MENU_KEYS = /^(?:\r|\x1b(?:\[27u|[[O][A-D])?)+$/

function showsLimitMenu(lines: readonly string[]): boolean {
  return (
    lines.some((line) => MENU_TITLE.test(line)) &&
    lines.some((line) => MENU_CHOICE.test(line)) &&
    showsOpenClaudeMenu({ lines })
  )
}

type PaneKeys = { open: boolean; typedAt: number | null; menuAt: number | null }

export class LimitMenuKeys {
  private readonly panes = new BoundedMap<string, PaneKeys>({ maxEntries: 512 })
  private heard: LimitMenuRuntime | null = null

  /** What a sweep's look at a terminal showed. Its keys are judged only while the menu is open. */
  note(runtime: LimitMenuRuntime, ptyId: string, screen: readonly string[]): void {
    const open = showsLimitMenu(screen)
    const pane = this.panes.get(ptyId)
    if (!open) {
      if (pane) {
        pane.open = false
      }
      return
    }
    this.listen(runtime)
    if (!pane?.open) {
      this.panes.set(ptyId, { open, typedAt: this.lastTypedAt(runtime, ptyId), menuAt: null })
    }
  }

  /** When the user last typed there, apart from the keys pressed in the menu. */
  lastTypedAt(runtime: LimitMenuRuntime, ptyId: string): number | null {
    const last = runtime.parts.records.terminalRunFacts.readLastDrivingInputAt(ptyId)
    const pane = this.panes.get(ptyId)
    return pane && pane.menuAt !== null && pane.menuAt === last ? pane.typedAt : last
  }

  private listen(runtime: LimitMenuRuntime): void {
    if (this.heard === runtime) {
      return
    }
    this.heard = runtime
    const { terminalRunFacts } = runtime.parts.records
    terminalRunFacts.onInput((ptyId, at, data) => {
      const pane = this.panes.get(ptyId)
      // Orca's own writes are told here too; only the user's move the driving time.
      if (!pane?.open || terminalRunFacts.readLastDrivingInputAt(ptyId) !== at) {
        return
      }
      const screen = runtime.parts.screens.terminalScreens.readRuled(ptyId)
      if (screen ? showsLimitMenu(screen.lines) : MENU_KEYS.test(data)) {
        pane.menuAt = at
      } else {
        pane.typedAt = at
      }
    })
  }
}
