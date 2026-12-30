// BAD-2240 (FORK.md "An agent asks before it uses a tab a person opened"): which browser calls use a
// page, and the setting that turns the question off. Pure: the host's gate, the CLI's wait and the
// Settings card read it.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Calls that open a tab; what they open is the caller's own. */
export const FORK_BROWSER_OPENS_TAB: ReadonlySet<string> = new Set([
  'browser.tabCreate',
  'browser.openUrl',
  'browser.tabProfileClone'
])

/** Calls that read or change nothing on a page: the tab list, profiles, and how windows share pages.
 *  A browser method in neither set, a new one from upstream too, asks. */
export const FORK_BROWSER_USES_NO_PAGE: ReadonlySet<string> = new Set([
  'browser.tabList',
  'browser.tabShow',
  'browser.tabCurrent',
  'browser.tabSwitch',
  'browser.tabAnnotations',
  'browser.tabProfileShow',
  'browser.extensionList',
  'browser.extensionReload',
  'browser.identity.get',
  'browser.identity.set',
  'browser.profileList',
  'browser.profileCreate',
  'browser.profileDelete',
  'browser.profileSetDefault',
  'browser.profileDetectBrowsers',
  'browser.profileListSourceSites',
  'browser.profileCookieRefreshSource',
  'browser.profileImportFromBrowser',
  'browser.profileImportSitesFromBrowser',
  'browser.profileRefreshCookies',
  'browser.profileClearCookies',
  'browser.profileClearDefaultCookies',
  'browser.profileClearGoogleCookies',
  'browser.clientHost.attach',
  'browser.clientHost.commandResult',
  'browser.clientHost.requestResult',
  'browser.clientHost.pageMetadata',
  'browser.clientHost.fileChannel.abort',
  'browser.clientHost.fileChannel.begin',
  'browser.clientHost.fileChannel.read',
  'browser.clientHost.fileChannel.write',
  // They name a copy or stream the caller already holds, not a page.
  'browser.downloadCopyStream',
  'browser.releaseDownloadCopy',
  'browser.readPrintPdf',
  'browser.releasePrintPdf',
  'browser.screencast.ack',
  'browser.screencast.unsubscribe'
])

export function forkBrowserCallMayAsk(method: string): boolean {
  return (
    method.startsWith('browser.') &&
    !FORK_BROWSER_OPENS_TAB.has(method) &&
    !FORK_BROWSER_USES_NO_PAGE.has(method)
  )
}

export function forkBrowserTabAskOn(settings: unknown): boolean {
  return !(
    typeof settings === 'object' &&
    settings !== null &&
    'forkBrowserTabAsk' in settings &&
    settings.forkBrowserTabAsk === false
  )
}

/** One Allow: a site, for one chat or terminal, until Orca restarts. */
export type ForkBrowserTabGrant = { id: string; site: string; who: string; allowedAt: number }
export type ForkBrowserTabGrantList = { grants: ForkBrowserTabGrant[] }

export const ForkBrowserTabGrantListParams = lazyZodSchema(() => z.object({}).strict())
export const ForkBrowserTabGrantForgetParams = lazyZodSchema(() =>
  z.object({ id: z.string().min(1).max(100) }).strict()
)
