// BAD-2322 (FORK.md): the agent's own rules behind "Allow for this session", under the request.
import { useTranslate } from '@/i18n/use-translate'
import { FORK_SESSION_ALLOWS_LISTED } from '#shared/fork/session-allows'

/** Whether the card's Details holds rules the card itself only counts. */
export const forkSessionAllowsCounted = (allows: readonly string[] | undefined): boolean =>
  (allows?.length ?? 0) > FORK_SESSION_ALLOWS_LISTED

export function ForkSessionAllows({
  allows,
  open
}: {
  allows: readonly string[]
  open: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const lead = t('fork.sessionAllows.lead', 'If allowed for this session:')
  const counted = forkSessionAllowsCounted(allows) && !open
  return (
    <div data-fork-session-allows={allows.length} className="text-xs break-words">
      <span className="font-medium">{lead}</span>{' '}
      {allows.length === 0
        ? t('fork.sessionAllows.none', 'only this request. The agent gave no rule to keep.')
        : counted
          ? t('fork.sessionAllows.count', '{{count}} rules. Details shows all of them.', {
              count: allows.length
            })
          : null}
      {counted ? null : (
        <ul className="space-y-0.5">
          {allows.map((rule) => (
            <li key={rule} className="whitespace-pre-wrap font-mono">
              {rule}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
