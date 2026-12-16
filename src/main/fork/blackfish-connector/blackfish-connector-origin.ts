// Blackfish Cloud connector (BAD-1889): its address with the provider set to Blackfish.
import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import { currentForkCloudServiceUrl } from '../stably-cloud/stably-cloud-source'

/**
 * The connector service on the Blackfish domain; a dev build may point it elsewhere with
 * ORCA_CONNECTOR_URL, as upstream's does. Null while no Blackfish domain is configured.
 */
export function blackfishConnectorOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string | null {
  return (
    cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged) ??
    currentForkCloudServiceUrl('connector')
  )
}
