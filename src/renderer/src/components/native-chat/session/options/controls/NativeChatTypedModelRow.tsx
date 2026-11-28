import { CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'

/** BAD-964: the row a model search no listed model matches offers, to use the id as typed. */
export function NativeChatTypedModelRow({
  id,
  disabled,
  onPick
}: {
  id: string
  disabled?: boolean
  onPick: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CommandItem
      value={`typed-model:${id}`}
      keywords={[id]}
      selection="palette"
      disabled={disabled}
      onSelect={() => onPick(id)}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{t('fork.typedModel.use', 'Use model {{id}}', { id })}</span>
        <span className="truncate text-xs text-muted-foreground">
          {t('fork.typedModel.description', 'Not in the list; the agent checks it when it runs')}
        </span>
      </span>
    </CommandItem>
  )
}
