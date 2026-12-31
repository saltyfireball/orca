import { useCallback, useEffect, useId, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapse } from '@/components/ui/collapse'
import { Label } from '@/components/ui/label'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import {
  automationsLeftLine,
  pauseLeft,
  readAutomationsLeftByWorkspaces,
  type AutomationsLeftOnHost,
  type LeavingWorkspace
} from './automations-left'

const NONE: readonly AutomationsLeftOnHost[] = []

type AutomationsLeft = {
  found: readonly AutomationsLeftOnHost[]
  pause: boolean
  setPause: (pause: boolean) => void
  /** Pauses only when the person ticked it, and only for the workspaces that were removed. */
  pauseIfChosen: (removed: readonly { id: string }[]) => void
}

/** The automations pointing at the workspaces a dialog asks about (BAD-2329). Never holds it up. */
export function useAutomationsLeft(
  workspaces: readonly LeavingWorkspace[],
  isOpen: boolean
): AutomationsLeft {
  const key = isOpen ? JSON.stringify(workspaces.map(({ id, hostId }) => ({ id, hostId }))) : ''
  const [read, setRead] = useState({ key: '', found: NONE })
  const [pauseFor, setPauseFor] = useState('')
  useEffect(() => {
    if (!key) {
      return
    }
    let current = true
    void readAutomationsLeftByWorkspaces(JSON.parse(key)).then(
      (found) => current && setRead({ key, found })
    )
    return () => {
      current = false
      // A dialog opened again for the same workspace starts unticked.
      setPauseFor('')
    }
  }, [key])
  const found = key && read.key === key ? read.found : NONE
  const pause = found.length > 0 && pauseFor === key
  const pauseIfChosen = useCallback(
    (removed: readonly { id: string }[]): void => {
      if (pause && removed.length > 0) {
        void pauseLeft(
          found,
          removed.map(({ id }) => id)
        )
      }
    },
    [found, pause]
  )
  return { found, pause, setPause: (next) => setPauseFor(next ? key : ''), pauseIfChosen }
}

export function AutomationsLeftNotice({
  automations: { found, pause, setPause },
  disabled,
  className
}: {
  automations: AutomationsLeft
  disabled?: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  return (
    <Collapse open={found.length > 0}>
      {found.length > 0 ? (
        <div className={className}>
          <DialogWarning className="wrap-anywhere">
            {t('fork.automationsLeft.pointHere', 'Still used by automations: {{names}}', {
              names: automationsLeftLine(found)
            })}
          </DialogWarning>
          <div className="flex items-center gap-2 pt-1.5">
            <Checkbox
              id={checkboxId}
              checked={pause}
              disabled={disabled}
              onCheckedChange={(checked) => setPause(checked === true)}
            />
            <Label htmlFor={checkboxId} variant="dialog-muted">
              {t('fork.automationsLeft.pauseAfter', 'Pause after deleting')}
            </Label>
          </div>
        </div>
      ) : null}
    </Collapse>
  )
}
