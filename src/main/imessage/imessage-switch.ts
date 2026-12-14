import { isMainThread, workerData } from 'node:worker_threads'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { forkIMessageConnectorHeld } from '../fork/imessage/imessage-self-chat-person'

export const IMESSAGE_CONNECTOR_ENV = 'ORCA_IMESSAGE_CONNECTOR'

export function imessageConnectorOn(): boolean {
  if (
    process.env.ORCA_ORCAD_SLOT_BUNDLE === '1' ||
    process.platform !== 'darwin' ||
    !isMainThread ||
    !hasAppEnvironment()
  ) {
    return false
  }
  const raw = process.env[IMESSAGE_CONNECTOR_ENV]?.trim().toLowerCase()
  const packaged = getAppEnvironment().isPackaged()
  // Fork (BAD-1789): held off in packaged builds by the fork's own switch too.
  return (raw === '1' || raw === 'true') && !packaged && !forkIMessageConnectorHeld(packaged)
}

export function imessageWorkerData(userData: string): { userData: string; enabled: true } | null {
  return imessageConnectorOn() ? { userData, enabled: true } : null
}

export function requireIMessageHost(): void {
  // The packaged-build decision belongs to the main thread's app environment.
  if (isMainThread || process.platform !== 'darwin' || workerData?.enabled !== true) {
    throw new Error('IMESSAGE_UNAVAILABLE')
  }
}
