// BAD-1473: the hook the orcad materializer calls when no packaged template is found.
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { ensureReleaseOrcadTemplate, isForkDevBuildVersion } from './release-orcad-template'

export const RELEASE_ORCAD_TEMPLATE_CACHE_DIR = 'orcad-release-templates'

/** True when this app is a Dev build, which deploys its matching release's orcad template. */
export function devBuildUsesReleaseOrcadTemplate(): boolean {
  return isForkDevBuildVersion(getAppEnvironment().getVersion())
}

/** The matching release's template directory for a Dev build; null for any other build. */
export function devBuildReleaseOrcadTemplate(): Promise<string> | null {
  const environment = getAppEnvironment()
  const appVersion = environment.getVersion()
  if (!isForkDevBuildVersion(appVersion)) {
    return null
  }
  return ensureReleaseOrcadTemplate({
    appVersion,
    cacheRoot: join(environment.getPath('userData'), RELEASE_ORCAD_TEMPLATE_CACHE_DIR)
  })
}
