// Linear from a token command (BAD-1387): what Connect Linear tells a server's bot about Linear
// without Orca Cloud. Nothing for this computer's own bots.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'

export function ForkLinearTokenCommandHint({
  host
}: {
  host: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!host) {
    return null
  }
  return (
    <p className="text-sm text-muted-foreground">
      {t(
        'fork.linearTokenCommand.serverHint',
        "Without Orca Cloud: in a window paired to {{host}}, set Settings > Blackfish > Linear from a command (forkLinearTokenCommand) to a command that prints a Linear API key. orca linear and every bot on {{host}} then use Linear as that key's user; mentions and new issues don't wake bots that way.",
        { host }
      )}
    </p>
  )
}
