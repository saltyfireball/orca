// The restart guard's updater calls, through upstream's slot: importing updater-service.ts itself
// would load electron-updater before the app is ready.
import { loadUpdaterService } from '../../updater/updater-service-slot'

export { getLoadedUpdateStatus, isQuittingForUpdate } from '../../updater/updater-service-slot'

export function quitAndInstall(): void {
  void loadUpdaterService()
    .then((updater) => updater.quitAndInstall())
    .catch((error: unknown) => console.error('[restart-guard] installing the update failed', error))
}
