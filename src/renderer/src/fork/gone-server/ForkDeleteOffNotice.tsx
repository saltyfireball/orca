// BAD-2342 (FORK.md): why Delete is off for a bot or group on a server that does not answer, and the way out.
import { ServerOff } from 'lucide-react'
import { ContextMenuItem, ContextMenuLabel } from '@/components/ui/context-menu'
import { DropdownMenuItem, DropdownMenuLabel } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { openGoneServerRow, useGoneServer } from './gone-server'

const PARTS = {
  context: { Reason: ContextMenuLabel, Item: ContextMenuItem },
  dropdown: { Reason: DropdownMenuLabel, Item: DropdownMenuItem }
}

export function ForkDeleteOffNotice({
  hostId,
  menu = 'context'
}: {
  hostId: ExecutionHostId
  menu?: keyof typeof PARTS
}): React.JSX.Element | null {
  const t = useTranslate()
  const server = useGoneServer(hostId)
  if (!server) {
    return null
  }
  const { Reason, Item } = PARTS[menu]
  const { environmentId } = server
  return (
    <>
      <Reason className="max-w-60 font-normal wrap-anywhere whitespace-normal">
        {t('fork.goneServer.deleteOff', 'Delete is off: {{server}} is not connected.', {
          server: server.name
        })}
      </Reason>
      {environmentId === null ? null : (
        <Item onSelect={() => openGoneServerRow(environmentId)}>
          <ServerOff className="size-3.5" />
          {t('fork.goneServer.removeServer', 'Remove server in Settings')}
        </Item>
      )}
    </>
  )
}
