// The share preview's warning about keys in the skill (FORK.md, BAD-2264): files and lines, never the
// value, and the .env files left out until the person adds them.
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { skillShareKeyLines } from '#shared/fork/skill-share-keys'
import type { SkillSharePreview } from '#shared/skills/sharing/skill-sharing-contract'

export function SkillShareKeyNotice({
  preview,
  onIncludeEnvFiles
}: {
  preview: Pick<SkillSharePreview, 'keys' | 'leftOutEnvFiles'>
  onIncludeEnvFiles: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { keys, leftOutEnvFiles } = preview
  if (keys.length === 0 && leftOutEnvFiles.length === 0) {
    return null
  }
  return (
    <section className="space-y-2 rounded-md border border-border p-3 text-xs">
      {keys.length > 0 ? (
        <p className="flex items-start gap-2 break-words" role="alert">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">
            {t(
              'fork.skillShareKeys.found',
              'This looks like it holds a key or password: {{lines}}. Anyone with the link could read it.',
              { lines: skillShareKeyLines(keys) }
            )}
          </span>
        </p>
      ) : null}
      {leftOutEnvFiles.length > 0 ? (
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 break-words text-muted-foreground">
            {t('fork.skillShareKeys.leftOut', 'Left out: {{files}}', {
              files: leftOutEnvFiles.join(', ')
            })}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={onIncludeEnvFiles}>
            {t('fork.skillShareKeys.include', 'Include')}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
