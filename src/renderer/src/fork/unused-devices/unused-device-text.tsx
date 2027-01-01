// BAD-2374 (FORK.md "A device nobody uses loses its access"): the line on a paired device that says when it
// loses its access, or that it did and why.
import React from 'react'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { UNUSED_DEVICE_DAYS, type ForkUnusedDeviceAccess } from '#shared/fork/unused-device-access'

export function useForkUnusedDeviceText(): (
  unused: ForkUnusedDeviceAccess | undefined
) => string | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const day = (at: number): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  return (unused) => {
    if (!unused) {
      return null
    }
    switch (unused.state) {
      case 'kept':
        return unused.by === 'server'
          ? t('fork.unusedDevices.keptServer', 'Kept when unused: it is a server')
          : t('fork.unusedDevices.kept', 'Kept when unused')
      case 'counting':
        return unused.warned
          ? t('fork.unusedDevices.endsSoon', 'Not used for a long time: access ends {{date}}', {
              date: day(unused.endsAt)
            })
          : t('fork.unusedDevices.ends', 'Access ends {{date}} if not used', {
              date: day(unused.endsAt)
            })
      case 'ended':
        return t(
          'fork.unusedDevices.ended',
          'Access ended {{ended}}: not used for {{days}} days (last {{used}})',
          { ended: day(unused.endedAt), days: UNUSED_DEVICE_DAYS, used: day(unused.lastUsedAt) }
        )
    }
  }
}

/** In the lists that have no Keep button, the line says where one is. */
export function ForkUnusedDeviceLine({
  unused
}: {
  unused: ForkUnusedDeviceAccess | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const text = useForkUnusedDeviceText()(unused)
  if (!unused || !text) {
    return null
  }
  const needsOwner = unused.state === 'ended' || (unused.state === 'counting' && unused.warned)
  return (
    <div className={cn('text-xs', needsOwner ? 'text-foreground' : 'text-muted-foreground')}>
      {text}
      {needsOwner
        ? ` · ${
            unused.state === 'ended'
              ? t(
                  'fork.unusedDevices.whereBack',
                  'Let it back in under Blackfish > Device approval'
                )
              : t('fork.unusedDevices.whereKeep', 'Keep it under Blackfish > Device approval')
          }`
        : null}
    </div>
  )
}
