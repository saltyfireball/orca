// BAD-2344 (FORK.md): beside a Delete button that is off, the reason and the way to the server's row.
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { forkDeleteOffText } from '#shared/fork/delete-off'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { forkRemoveServerText, openGoneServerRow, useGoneServer } from './gone-server'

export function ForkDeleteOffNote({
  hostId,
  className,
  onLeave
}: {
  hostId: ExecutionHostId
  className?: string
  /** Closes what covers the Settings page. */
  onLeave?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const server = useGoneServer(hostId)
  if (!server) {
    return null
  }
  const { environmentId } = server
  return (
    <p className={cn('text-xs wrap-anywhere text-muted-foreground', className)}>
      {forkDeleteOffText(t, server.name)}
      {environmentId === null ? null : (
        <>
          {' '}
          <Button
            variant="link-underlined"
            size="inlineText"
            onClick={() => {
              onLeave?.()
              openGoneServerRow(environmentId)
            }}
          >
            {forkRemoveServerText(t)}
          </Button>
        </>
      )}
    </p>
  )
}
