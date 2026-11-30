// BAD-1189 (FORK.md "Claude models follow the account"): after this app selects a paired server's
// Claude account, its Claude model answers held here were the previous account's.
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { forgetHostModelCatalogSnapshots } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { bumpServerAccountModelCatalog } from './server-account-model-catalog-epoch'

export function forgetServerClaudeModelCatalog(target: RuntimeClientTarget): void {
  if (target.kind !== 'environment') {
    return
  }
  forgetHostModelCatalogSnapshots(target, ['claude'])
  bumpServerAccountModelCatalog(target.environmentId)
}
