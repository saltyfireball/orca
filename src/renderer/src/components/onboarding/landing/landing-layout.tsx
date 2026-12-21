import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import type { ShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { ForkLandingBrand } from '@/fork/brand/ForkBrandMark'

export type LandingShortcutItem = {
  id: string
  shortcut: ShortcutKeyComboDetails
  action: string
}

export const LANDING_ACTION_BUTTON_CLASS =
  'inline-flex max-w-full items-center justify-center gap-1.5 @max-xs:w-full @max-xs:px-2 bg-secondary/70 border border-border/80 text-foreground font-medium text-sm px-4 py-2 rounded-md cursor-pointer hover:bg-accent transition-colors'

// BAD-1950: Blackfish's mark and name (FORK.md "Blackfish art").
export function LandingBrand(): React.JSX.Element {
  return <ForkLandingBrand />
}

export function LandingShortcutList({
  shortcuts
}: {
  shortcuts: readonly LandingShortcutItem[]
}): React.JSX.Element {
  return (
    <div className="mt-6 w-full max-w-xs space-y-2 @max-xs:mt-2">
      {shortcuts.map((shortcut) => (
        <div
          key={shortcut.id}
          className="grid grid-cols-[1fr_auto] items-center gap-3 @max-xs:grid-cols-1 @max-xs:justify-items-center @max-xs:gap-1 @max-xs:text-center"
        >
          <span className="text-sm text-muted-foreground">{shortcut.action}</span>
          <ShortcutKeyCombo
            keys={shortcut.shortcut.keys}
            doubleTap={shortcut.shortcut.doubleTap}
            className="@max-xs:max-w-full @max-xs:flex-wrap @max-xs:justify-center"
            separatorClassName="mx-0.5 text-[10px] text-muted-foreground"
          />
        </div>
      ))}
    </div>
  )
}
