// BAD-2016 (FORK.md "Build slots"): the workers panel's line for this machine's build slots,
// shown while anything holds or waits for one. The tooltip names who runs and who waits.
import { useTranslate } from '@/i18n/use-translate'
import { useForkGate } from './use-fork-gate'

export function ForkGateLine(): React.JSX.Element | null {
  const t = useTranslate()
  const gate = useForkGate()
  if (!gate || gate.holders.length + gate.waiting.length === 0) {
    return null
  }
  const text = t('fork.gate.line', 'Build slots: {{used}}/{{slots}} in use, {{waiting}} waiting', {
    used: gate.holders.length,
    slots: gate.slots,
    waiting: gate.waiting.length
  })
  const detail = [
    ...gate.holders.map((entry) => t('fork.gate.running', 'Running: {{label}}', entry)),
    ...gate.waiting.map((entry, index) =>
      t('fork.gate.waiting', 'Waiting #{{position}}: {{label}}', {
        position: index + 1,
        label: entry.label
      })
    )
  ].join('\n')
  return (
    <p
      data-fork-gate-line=""
      title={detail}
      className="flex h-[30px] shrink-0 items-center truncate px-2 text-xs text-muted-foreground"
    >
      {text}
    </p>
  )
}

/** The workers panel's body: the build slots line, then upstream's rows (`WorkerDockRoster.tsx`,
 *  which is at its line limit, so this replaces its body div and keeps its classes). */
export function ForkGatePanelBody({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="@container/dock-list flex flex-col p-1.5">
      <ForkGateLine />
      {children}
    </div>
  )
}
