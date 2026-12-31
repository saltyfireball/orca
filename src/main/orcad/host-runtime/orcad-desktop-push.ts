import process from 'node:process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { currentForkStablyCloudEnabled } from '../../fork/stably-cloud/stably-cloud-source'
import type { ExecutionHostPushCoverage } from '../../runtime/push/push-burst-slots'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import { resolvePushGatewayOrigin } from '../../runtime/push/push-gateway-origin'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'

/** Phones register push tokens with this host; the service stops when orcad quits. */
export function startOrcadDesktopPushService(
  runtime: OrcaRuntimeService,
  runtimeRpc: OrcaRuntimeRpcServer,
  coverage?: ExecutionHostPushCoverage
): void {
  if (!currentForkStablyCloudEnabled()) {
    return // Fork (BAD-896)
  }
  const pushService = DesktopPushService.create({
    runtime,
    runtimeRpc,
    coverage,
    gatewayUrl: resolvePushGatewayOrigin(process.env, getAppEnvironment().isPackaged())
  })
  pushService?.start()
  getAppEnvironment().onWillQuit(() => pushService?.stop())
}
