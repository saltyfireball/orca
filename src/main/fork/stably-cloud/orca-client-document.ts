// Upstream v1.4.320 signs a bot's MCP tool in under Orca's client ID metadata document on orca.dev,
// which it also fetches first. A build or person not on Orca's cloud calls no upstream host
// (BAD-896) and is not Orca to the tool's server, so there the sign-in registers a client instead,
// as every version before it did.
import { currentForkCloudProvider } from './stably-cloud-source'

export function forkSignsToolsInAsOrca(): boolean {
  return currentForkCloudProvider() === 'orca'
}
