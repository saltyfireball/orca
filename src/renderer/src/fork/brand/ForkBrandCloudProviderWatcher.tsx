// Blackfish branding (BAD-1950, FORK.md "Blackfish everywhere the product is named"):
// the renderer's translations keep upstream's service names ("Orca Cloud") while the cloud provider
// is upstream's. A provider change re-renders translated text, which the plain-text cache holds.
import { useEffect, useRef } from 'react'
import { setForkBrandCloudProviderReader } from '../../../../shared/fork/brand/fork-brand'
import { forkCloudProvider } from '../../../../shared/fork/stably-cloud'
import { advanceTranslationResourceVersion } from '@/i18n/translation-resource-version'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { installForkBrandToasts } from './fork-brand-toasts'

setForkBrandCloudProviderReader(() => forkCloudProvider(useAppStore.getState().settings))
installForkBrandToasts()

export function ForkBrandCloudProviderWatcher(): null {
  const provider = useAppStoreKey('settings', (settings) => forkCloudProvider(settings))
  const shown = useRef(provider)
  useEffect(() => {
    if (shown.current !== provider) {
      shown.current = provider
      advanceTranslationResourceVersion()
    }
  }, [provider])
  return null
}
