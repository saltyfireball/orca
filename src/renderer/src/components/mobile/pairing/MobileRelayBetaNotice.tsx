import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useForkMobileCopy } from '@/fork/cloud-sign-in-copy/fork-mobile-copy'

// Retain the beta qualifier wherever public builds offer Relay.
export function MobileRelayBetaNotice({ className }: { className?: string }): React.JSX.Element {
  const t = useTranslate()
  const forkMobile = useForkMobileCopy()
  return (
    <p className={cn('text-[11px] text-muted-foreground', className)}>
      {forkMobile?.relayBeta ??
        t('auto.components.settings.MobileRelayBetaNotice.notice', 'Orca Relay is in beta.')}
    </p>
  )
}
