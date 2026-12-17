// A paired server on another cloud than this computer (BAD-1944, FORK.md "A paired server's cloud"):
// the words, and the provider an older server's refused sign-in link names (an older server does not
// say its own). No host store here, so the sign-in follower can call it; fork-host-cloud.ts has the rest.
import { useSyncExternalStore } from 'react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  blackfishCloudServiceUrl,
  forkCloudProvider,
  type ForkCloudProvider
} from '../../../../shared/fork/stably-cloud'
import { isOrcaCloudSignInPage } from '../../../../shared/orca-account-server-sign-in'

/** A server on another cloud: its provider, and this computer's. */
export type ForkHostOtherCloud = { theirs: ForkCloudProvider; mine: ForkCloudProvider }

const learned = new Map<ExecutionHostId, ForkCloudProvider>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setLearned(hostId: ExecutionHostId, provider: ForkCloudProvider | null): void {
  if ((learned.get(hostId) ?? null) === provider) {
    return
  }
  if (provider) {
    learned.set(hostId, provider)
  } else {
    learned.delete(hostId)
  }
  listeners.forEach((listener) => listener())
}

/** The provider whose sign-in page `url` is, as this computer knows them; null for any other site. */
export function forkCloudOfSignInLink(url: string, settings: unknown): ForkCloudProvider | null {
  if (isOrcaCloudSignInPage(url, null, { provider: 'orca' })) {
    return 'orca'
  }
  const blackfishLoginUrl = blackfishCloudServiceUrl(settings, 'login')
  return blackfishLoginUrl &&
    isOrcaCloudSignInPage(url, null, { provider: 'blackfish', blackfishLoginUrl })
    ? 'blackfish'
    : null
}

/** Which of two providers differ in a way worth telling: both real clouds, not the same one. */
export function forkOtherCloud(
  theirs: ForkCloudProvider | null | undefined,
  mine: ForkCloudProvider
): ForkHostOtherCloud | null {
  return theirs && mine !== 'none' && theirs !== mine ? { theirs, mine } : null
}

/** "Orca Cloud" or "Blackfish Cloud". */
export function forkCloudName(provider: ForkCloudProvider): string {
  return provider === 'blackfish'
    ? translate('fork.hostCloud.blackfish', 'Blackfish Cloud')
    : provider === 'orca'
      ? translate('fork.hostCloud.orca', 'Orca Cloud')
      : translate('fork.hostCloud.none', 'no cloud')
}

/** "<host> uses Orca Cloud, and this computer uses Blackfish Cloud. ..." */
export function forkOtherCloudLine(host: string, other: ForkHostOtherCloud): string {
  return translate(
    'fork.hostCloud.line',
    '{{host}} uses {{theirs}}, and this computer uses {{mine}}. Its sign-in and share links would go to {{theirs}}.',
    { host, theirs: forkCloudName(other.theirs), mine: forkCloudName(other.mine) }
  )
}

/**
 * A server's sign-in link this computer refused: when it is another cloud's page, remembers that
 * cloud for the server and gives the line that says so; null keeps the stock refusal.
 */
export function forkHostSignInLinkRefused(
  hostId: ExecutionHostId,
  url: string,
  host: string
): string | null {
  const settings = useAppStore.getState().settings
  const theirs = forkCloudOfSignInLink(url, settings)
  const other = forkOtherCloud(theirs, forkCloudProvider(settings))
  if (!other) {
    return null
  }
  setLearned(hostId, other.theirs)
  return forkOtherCloudLine(host, other)
}

/** The provider learned from a server's refused sign-in link, or null. */
export function useLearnedHostCloud(hostId: ExecutionHostId): ForkCloudProvider | null {
  return useSyncExternalStore(subscribe, () => learned.get(hostId) ?? null)
}

/** Forgets what a refused link said, as after the server's provider was switched. */
export function forgetLearnedHostCloud(hostId: ExecutionHostId): void {
  setLearned(hostId, null)
}

/** Test seam: forgets every learned provider. */
export function resetForkHostCloudForTests(): void {
  learned.clear()
}
