import { useEffect, useId, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapse } from '@/components/ui/collapse'
import { Label } from '@/components/ui/label'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import {
  projectWorkersLeftLine,
  readProjectWorkersLeft,
  stopProjectWorkersLeft,
  type RemovedProject,
  type WorkersLeftOnHost
} from './project-workers-left'

const NONE: readonly WorkersLeftOnHost[] = []

type ProjectWorkersLeft = {
  found: readonly WorkersLeftOnHost[]
  stop: boolean
  setStop: (stop: boolean) => void
  /** Runs the removal, then stops the workers when the person ticked it and the project is gone. */
  remove: (removal: () => void | Promise<unknown>) => Promise<void>
}

/** The workers a project's chats have in other projects (BAD-2369). Never holds the dialog up. */
export function useProjectWorkersLeft(
  projects: readonly RemovedProject[],
  isOpen: boolean
): ProjectWorkersLeft {
  const key = isOpen
    ? JSON.stringify(projects.map(({ repoId, hostId }) => ({ repoId, hostId })))
    : ''
  const [read, setRead] = useState({ key: '', found: NONE })
  const [stopFor, setStopFor] = useState('')
  useEffect(() => {
    if (!key) {
      return
    }
    let current = true
    void readProjectWorkersLeft(JSON.parse(key)).then((found) => current && setRead({ key, found }))
    return () => {
      current = false
      // Opened again, the dialog asks afresh and starts unticked.
      setRead({ key: '', found: NONE })
      setStopFor('')
    }
  }, [key])
  const found = key && read.key === key ? read.found : NONE
  const stop = found.length > 0 && stopFor === key
  const remove = async (removal: () => void | Promise<unknown>): Promise<void> => {
    await removal()
    if (stop) {
      await stopProjectWorkersLeft(
        found,
        ({ repoId, hostId }) =>
          !useAppStore
            .getState()
            .repos.some((repo) => repoMatchesHostIdentity(repo, repoId, hostId))
      )
    }
  }
  return { found, stop, setStop: (next) => setStopFor(next ? key : ''), remove }
}

export function ProjectWorkersLeftNotice({
  workers: { found, stop, setStop }
}: {
  workers: ProjectWorkersLeft
}): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  return (
    <Collapse open={found.length > 0}>
      {found.length > 0 ? (
        <div>
          <DialogWarning className="wrap-anywhere">
            {t(
              'fork.projectWorkersLeft.keepRunning',
              'Workers this project started elsewhere keep running: {{names}}',
              { names: projectWorkersLeftLine(found) }
            )}
          </DialogWarning>
          <div className="flex items-center gap-2 pt-1.5">
            <Checkbox
              id={checkboxId}
              checked={stop}
              onCheckedChange={(checked) => setStop(checked === true)}
            />
            <Label htmlFor={checkboxId} variant="dialog-muted">
              {t('fork.projectWorkersLeft.stopAfter', 'Stop them after removing')}
            </Label>
          </div>
        </div>
      ) : null}
    </Collapse>
  )
}
