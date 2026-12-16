import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import { ORCA_CLOUD_SERVICE_URLS } from '../../../shared/fork/stably-cloud'
import { currentForkCloudServiceUrl } from '../../fork/stably-cloud/stably-cloud-source'

export function resolvePushGatewayOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  // Fork (BAD-1887): the provider's push gateway. With none the address is Orca's, and the gateway
  // client refuses every request (forkStablyCloudGate), so nothing is sent.
  return (
    cleanCloudServiceOrigin(env.ORCA_PUSH_GATEWAY_URL, !packaged) ??
    currentForkCloudServiceUrl('push') ??
    ORCA_CLOUD_SERVICE_URLS.push
  )
}
