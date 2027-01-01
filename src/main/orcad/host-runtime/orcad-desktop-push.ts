import process from 'node:process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { currentForkStablyCloudEnabled } from '../../fork/stably-cloud/stably-cloud-source'
import type { ExecutionHostPushCoverage } from '../../runtime/push/push-burst-slots'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import { resolvePushGatewayOrigin } from '../../runtime/push/push-gateway-origin'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { settleHeldPhoneAlerts } from '../../fork/held-phone-alerts/held-alerts-at-quit'

/** Phones register push tokens with this host; the service stops when orcad quits. */
export function startOrcadDesktopPushService(
  runtime: OrcaRuntimeService,
  runtimeRpc: OrcaRuntimeRpcServer,
  registerCleanup: (cleanup: () => Promise<void>) => void,
  desktopPairing?: { executionHostPushCoverage?: ExecutionHostPushCoverage }
): void {
  if (!currentForkStablyCloudEnabled()) {
    return // Fork (BAD-896)
  }
  const pushService = DesktopPushService.create({
    runtime,
    runtimeRpc,
    coverage: desktopPairing?.executionHostPushCoverage,
    gatewayUrl: resolvePushGatewayOrigin(process.env, getAppEnvironment().isPackaged())
  })
  pushService?.start()
  getAppEnvironment().onWillQuit(() => void pushService?.stop())
  // Fork (BAD-2363): a quit handler is not waited for, and a question held for a phone leaves at the stop.
  registerCleanup(() => settleHeldPhoneAlerts(pushService?.stop()))
}
