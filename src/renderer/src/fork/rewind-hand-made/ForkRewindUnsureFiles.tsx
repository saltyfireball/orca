// BAD-2233 (FORK.md "Turn checkpoints"): the rewind dialog's question about files the agent may not
// have made. They stay unless the person ticks the box, having seen each name.
import { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import {
  forkRewindShownName,
  type ForkRewindUnsure,
  type ForkRewindUnsureFile
} from '#shared/fork/rewind-hand-made'

export function ForkRewindUnsureFiles({
  files,
  more,
  agreed,
  onAgreedChange
}: {
  files: readonly ForkRewindUnsureFile[]
  more: number
  agreed: boolean
  onAgreedChange: (agreed: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const checkboxId = useId()
  return (
    <div className="rounded-lg border border-border/70 px-3 py-2.5">
      <p className="text-sm font-medium text-foreground">
        {t('fork.rewindHandMade.title', 'These files may hold work that is not from the agent')}
      </p>
      <ul className="scrollbar-sleek mt-1.5 max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
        {files.map((file) => (
          <li key={file.path} className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 break-all font-mono text-foreground">
              {forkRewindShownName(file.path)}
            </span>
            <span className="shrink-0">
              {file.deletes
                ? t('fork.rewindHandMade.deletes', 'would be deleted')
                : t('fork.rewindHandMade.changes', 'would lose its changes')}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {t('fork.rewindHandMade.more', '+{{count}} more, which are kept', { count: more })}
        </p>
      ) : null}
      <label htmlFor={checkboxId} className="mt-2.5 flex cursor-pointer items-center gap-3 text-sm">
        <Checkbox
          id={checkboxId}
          checked={agreed}
          onCheckedChange={(checked) => onAgreedChange(checked === true)}
        />
        {t('fork.rewindHandMade.agree', 'Rewind the files listed here too')}
      </label>
    </div>
  )
}

/** Names what the rewind deletes without asking: files the agent made, maybe edited by the person. */
export function ForkRewindAgentMadeFiles({
  files
}: {
  files: Pick<ForkRewindUnsure, 'filesAgentMade' | 'filesAgentMadeMore' | 'filesListCut'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { filesAgentMade: made = [], filesAgentMadeMore: more = 0, filesListCut } = files
  if (made.length === 0 && !filesListCut) {
    return null
  }
  return (
    <div className="rounded-lg border border-border/70 px-3 py-2.5">
      <p className="text-sm font-medium text-foreground">
        {t('fork.rewindHandMade.agentMade', 'Files the agent made, which will be deleted')}
      </p>
      <ul className="scrollbar-sleek mt-1.5 max-h-40 space-y-0.5 overflow-y-auto text-xs">
        {made.map((file) => (
          <li key={file} className="break-all font-mono text-foreground">
            {forkRewindShownName(file)}
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {t('fork.rewindHandMade.agentMadeMore', '+{{count}} more, which are kept', {
            count: more
          })}
        </p>
      ) : null}
      {filesListCut ? (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {t(
            'fork.rewindHandMade.listCut',
            'Orca could not list every file. Files it did not list are kept.'
          )}
        </p>
      ) : null}
    </div>
  )
}
