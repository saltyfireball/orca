// A person picked in the Share dialog's Add field: a chip in the field until Share saves them.
import { Mail, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { GitHubIcon } from '../../icons/GitHubIcon'
import { botShareGitHubLabel } from '../../../../../shared/fork/bot-share-github'
import type { TeamShareSuggestion } from './bot-team-share-people'

export function stagedName(suggestion: TeamShareSuggestion): string {
  return suggestion.kind === 'github' ? botShareGitHubLabel(suggestion.login) : suggestion.email
}

export function TeamShareStagedChip({
  suggestion,
  onRemove
}: {
  suggestion: TeamShareSuggestion
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = stagedName(suggestion)
  return (
    <Badge variant="promptPill">
      {suggestion.kind === 'github' ? (
        <GitHubIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        <Mail className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <span className="min-w-0 truncate text-[13px] font-normal">{name}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        className="size-5"
        aria-label={t('bots.teamShare.removePerson', 'Remove {{name}}', { name })}
        // Keep focus in the field, so typing goes on after a removal.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onRemove}
      >
        <X className="size-3" />
      </Button>
    </Badge>
  )
}
