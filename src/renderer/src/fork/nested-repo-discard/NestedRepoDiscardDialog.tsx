// BAD-2248: the second question, asked only after the host named what a discard would lose. The way
// back is focused, so a second Enter from the first question deletes nothing.
import { useRef } from 'react'
import { Trash } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

export function NestedRepoDiscardDialog({
  refusals,
  onCancel,
  onConfirm
}: {
  refusals: readonly string[]
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const cancelRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent
        className="max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t('fork.nestedRepoDiscard.title', 'Delete a separate repository too?')}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t(
              'fork.nestedRepoDiscard.description',
              'It was kept because it may hold work that exists nowhere else. Push that work or move it out to keep it. Deleting cannot be undone.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-48 space-y-2 overflow-y-auto rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs scrollbar-sleek">
          {refusals.map((refusal) => (
            <div key={refusal} className="break-words text-foreground">
              {refusal}
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button ref={cancelRef} type="button" variant="outline" onClick={onCancel}>
            {t('fork.nestedRepoDiscard.keep', 'Keep')}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            <Trash className="size-4" />
            {t('fork.nestedRepoDiscard.confirm', 'Delete anyway')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
