// A sign-in prompt's small switch to the other cloud (BAD-1956, FORK.md "Blackfish Cloud is the
// default provider"): "Use Orca Cloud instead" while Blackfish Cloud is the provider, and "Use
// Blackfish Cloud instead" while Orca's is and this build (or forkCloudDomain) has a Blackfish domain.
import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  forkCloudDomain,
  forkCloudProvider,
  type ForkCloudProvider
} from '../../../../shared/fork/stably-cloud'
import { forkCloudName } from '../host-cloud/fork-host-cloud-link'

/** The cloud a sign-in prompt can switch to, or null when there is none to offer. */
export function forkOtherSignInCloud(settings: unknown): ForkCloudProvider | null {
  const provider = forkCloudProvider(settings)
  if (provider === 'blackfish') {
    return 'orca'
  }
  return provider === 'orca' && forkCloudDomain(settings) ? 'blackfish' : null
}

/** Sets this computer's provider, then reads the account again under it. */
export async function switchForkSignInCloud(provider: ForkCloudProvider): Promise<void> {
  await appStoreActions.updateSettings({ forkCloudProvider: provider })
  await appStoreActions.fetchOrcaProfileAuthStatus()
}

export function ForkCloudSwitchLink({
  className
}: {
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const other = useAppStoreKey('settings', forkOtherSignInCloud)
  const signingIn = useAppStoreKey('orcaProfileSignInProgress', (progress) => Boolean(progress))
  if (!other) {
    return null
  }
  return (
    <Button
      type="button"
      variant="link"
      size="inlineText"
      className={cn('text-xs text-muted-foreground', className)}
      disabled={signingIn}
      onClick={() => void switchForkSignInCloud(other)}
    >
      {t('fork.cloudSignIn.useOther', 'Use {{cloud}} instead', { cloud: forkCloudName(other) })}
    </Button>
  )
}
