// BAD-1735 (FORK.md "Server updates"): upstream's updater.check, updater.download and
// updater.install pick, fetch and install the build this host runs (a check may name any release
// with targetTag). No orca command calls them (the app's update card does, over a paired window's
// pairing, and the phone's Restart Orca), so the orca CLI calling one is an agent speaking the RPC
// by hand: it waits for a person in the app (host-update), as BAD-1683's `orca servers update`
// does, and a host with no window (a server) refuses. The window, a paired window and a phone go as
// before.
import { forkHoldByHandMethods, type ByHandHold } from '../pairing-person/rpc-by-hand-person'

type UpdaterParams = {
  targetTag?: unknown
  expectedVersion?: unknown
  includePrerelease?: unknown
  includePerfPrerelease?: unknown
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 128) : null

function read(params: unknown): UpdaterParams {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown.
  return (params ?? {}) as UpdaterParams
}

function checkDetail(params: unknown): string {
  const p = read(params)
  const tag = text(p.targetTag)
  const parts = [
    tag ? `release ${tag}` : 'the newest release',
    ...(p.includePrerelease === true ? ['prereleases included'] : []),
    ...(p.includePerfPrerelease === true ? ['performance prereleases included'] : [])
  ]
  return `Check for an update to install on this host: ${parts.join(', ')} (updater.check).`
}

function installDetail(params: unknown): string {
  const version = text(read(params).expectedVersion)
  return `Install the downloaded update on this host${version ? `, version ${version},` : ''} and restart it (updater.install).`
}

/** What each held updater method asks; updater.getStatus and restartImpact only read. */
export const FORK_HOST_UPDATER_HOLDS: Readonly<Record<string, ByHandHold>> = {
  'updater.check': { action: 'host-update', detail: checkDetail },
  'updater.download': {
    action: 'host-update',
    detail: () => 'Download the update found on this host (updater.download).'
  },
  'updater.install': { action: 'host-update', detail: installDetail }
}

/** Hook in updater.ts: check, download and install ask a person first when the orca CLI calls. */
export function forkHoldHostUpdaterMethods<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'updater', FORK_HOST_UPDATER_HOLDS)
}
