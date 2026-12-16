import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  assertForkStablyCloudOn,
  forkCloudServiceUrl,
  isCurrentForkCloudHost
} from '../fork/stably-cloud/stably-cloud-source'

function isPackaged(): boolean {
  try {
    return getAppEnvironment().isPackaged()
  } catch {
    return false
  }
}

export function resolveArtifactCloudApiUrl(
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackaged()
): string {
  assertForkStablyCloudOn() // Fork (BAD-896)
  const candidate = override?.trim() || env.ORCA_ARTIFACTS_API_URL?.trim()
  const url = new URL(candidate || forkCloudServiceUrl('share')) // Fork (BAD-1887)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  // Fork (BAD-1887): the provider's own hosts (onorca.dev and orca.dev for Orca, its domain for Blackfish).
  const firstParty = isCurrentForkCloudHost(url.hostname, 'share')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && !packaged)) {
    throw new Error('Artifact API URLs must use HTTPS; local development may use loopback HTTP.')
  }
  if (!firstParty && !loopback) {
    throw new Error("Artifact API URLs must use the cloud provider's own host or a loopback host.")
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Artifact API URL must be an origin without credentials, paths, or parameters.')
  }
  return url.origin
}

export function allowsArtifactCloudAuthOverride(
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackaged()
): boolean {
  return env.NODE_ENV !== 'production' && !packaged
}
