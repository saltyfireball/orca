import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'
import { requireForkCloudServiceUrl } from '../fork/stably-cloud/stably-cloud-source'

// The connector's canonical host is the provider's (BAD-1887; Orca's is connector.orca.dev, and
// connector.onorca.dev still serves the same service, so released desktops that default to it keep
// working).
export function resolveConnectorOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return (
    cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged) ??
    requireForkCloudServiceUrl('connector')
  )
}
