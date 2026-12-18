// Blackfish first (BAD-1950, BAD-1953, FORK.md "Blackfish first in About and Help"): the native About
// panel (app menu > About Blackfish) names Blackfish, its version, who makes it and the maker's
// website, with one small "Based on Orca by Stably AI" line; the Help menu leads with Blackfish's
// website, GitHub and issue page and ends with Acknowledgements and Licenses, which opens the bundled
// notices (Orca's MIT notice first). Maker name and website are build defines; unset shows neither.
import { app, shell } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import {
  forkBrandCompany,
  forkBrandCompanyUrl,
  FORK_BRAND_NAME,
  FORK_UPSTREAM_CREDIT
} from '../../../shared/fork/brand/fork-brand'
import { FORK_LINKS } from '../../../shared/fork/brand/fork-links'
import { openThirdPartyNotices } from '../third-party-notices/third-party-notices-bridge'

/** "Based on Orca by Stably AI": the one quiet line About gives upstream. */
export function forkUpstreamCreditLine(): string {
  return translateMain('fork.credits.basedOn', 'Based on {{upstream}} by {{author}}', {
    upstream: FORK_UPSTREAM_CREDIT.name,
    author: FORK_UPSTREAM_CREDIT.author
  })
}

/** "by <maker>", or null when the build names no maker. */
export function forkMakerLine(): string | null {
  const maker = forkBrandCompany()
  return maker ? translateMain('fork.about.byMaker', 'by {{company}}', { company: maker }) : null
}

/** "(c) <year> <maker>", or null when the build names no maker. */
export function forkCopyrightLine(year = new Date().getFullYear()): string | null {
  const maker = forkBrandCompany()
  return maker ? `\u00A9 ${year} ${maker}` : null
}

/**
 * Upstream's About options (name, version and its GPU line) with Blackfish's maker, copyright and
 * website first and the upstream acknowledgement last.
 */
export function forkAboutPanelOptions(
  options: Electron.AboutPanelOptionsOptions,
  platform: NodeJS.Platform
): Electron.AboutPanelOptionsOptions {
  const maker = forkMakerLine()
  const website = forkBrandCompanyUrl()
  const copyright = forkCopyrightLine()
  const credit = forkUpstreamCreditLine()
  // Upstream puts its GPU line in copyright on Linux and in credits elsewhere.
  const gpu = platform === 'linux' ? options.copyright : options.credits
  const lines = (...parts: (string | null | undefined)[]): string =>
    parts.filter(Boolean).join('\n')
  if (platform === 'linux') {
    // Linux shows copyright and website (a link), not credits.
    return {
      applicationName: options.applicationName,
      applicationVersion: options.applicationVersion,
      copyright: lines(maker, copyright, gpu, credit),
      website: website ?? FORK_LINKS.github
    }
  }
  return {
    applicationName: options.applicationName,
    applicationVersion: options.applicationVersion,
    ...(copyright ? { copyright } : {}),
    credits: [lines(maker, website), lines(gpu, credit)].filter(Boolean).join('\n\n')
  }
}

const openUrl = (url: string): void => void shell.openExternal(url)

/** Opens the bundled notices (Orca's MIT license and copyright first, then every package's). */
export function openForkAcknowledgements(): Promise<unknown> {
  return openThirdPartyNotices(
    {
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      cwd: process.cwd()
    },
    (file) => shell.openPath(file)
  ).then((result) => {
    // No notices file (a source run without one): the upstream license page still carries Orca's notice.
    if (!result.ok) {
      openUrl(FORK_UPSTREAM_CREDIT.licenseUrl)
    }
    return result
  })
}

/** Blackfish's own Help items: its website (when the build names one), GitHub and issue page. */
export function forkHelpLeadMenuItems(): Electron.MenuItemConstructorOptions[] {
  const website = forkBrandCompanyUrl()
  return [
    ...(website
      ? [
          {
            label: translateMain('fork.help.website', '{{product}} Website', {
              product: FORK_BRAND_NAME
            }),
            click: () => openUrl(website)
          }
        ]
      : []),
    {
      label: translateMain('fork.help.github', '{{product}} on GitHub', {
        product: FORK_BRAND_NAME
      }),
      click: () => openUrl(FORK_LINKS.github)
    },
    {
      label: translateMain('fork.help.reportIssue', 'Report an Issue'),
      click: () => openUrl(FORK_LINKS.newIssue)
    },
    { type: 'separator' }
  ]
}

/** Upstream's Help items between Blackfish's own and Acknowledgements and Licenses at the bottom. */
export function forkHelpSubmenu(
  upstream: Electron.MenuItemConstructorOptions[]
): Electron.MenuItemConstructorOptions[] {
  return [
    ...forkHelpLeadMenuItems(),
    ...upstream,
    { type: 'separator' },
    {
      label: translateMain('fork.help.acknowledgements', 'Acknowledgements and Licenses'),
      click: () => void openForkAcknowledgements()
    }
  ]
}
