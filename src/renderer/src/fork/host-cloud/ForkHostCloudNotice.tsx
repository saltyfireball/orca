// "<host> uses Orca Cloud, and this computer uses Blackfish Cloud." with the one click that moves the
// server to this computer's cloud (BAD-1944, FORK.md "A paired server's cloud").
import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { switchForkHostCloud } from './fork-host-cloud'
import { forkCloudName, forkOtherCloudLine, type ForkHostOtherCloud } from './fork-host-cloud-link'

export function ForkHostCloudNotice({
  hostId,
  host,
  other
}: {
  hostId: ExecutionHostId
  host: string
  other: ForkHostOtherCloud
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const onSwitch = (): void => {
    setBusy(true)
    setError(null)
    switchForkHostCloud(hostId, other.mine)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false))
  }
  return (
    <div role="status" className="flex flex-col gap-1">
      <p>{forkOtherCloudLine(host, other)}</p>
      {error ? <p className="text-destructive">{error}</p> : null}
      <Button variant="outline" size="xs" className="self-start" disabled={busy} onClick={onSwitch}>
        {busy ? <Loader2 className="animate-spin" /> : null}
        {t('fork.hostCloud.switch', 'Use {{cloud}} on {{host}}', {
          cloud: forkCloudName(other.mine),
          host
        })}
      </Button>
    </div>
  )
}
