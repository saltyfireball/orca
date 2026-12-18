// Blackfish branding (BAD-1950, FORK.md "Blackfish everywhere the product is named"): the native
// About panel (app menu > About Blackfish) names who makes Blackfish when the build names one and
// credits Orca, open source by Stably AI, with its project link and license, beside upstream's GPU
// line. The Help menu carries the same credit.
import { shell } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import { forkBrandCompany, FORK_UPSTREAM_CREDIT } from '../../../shared/fork/brand/fork-brand'

/** "Built on Orca, open source by Stably AI (MIT License): https://github.com/stablyai/orca" */
export function forkUpstreamCreditLine(): string {
  return translateMain(
    'fork.credits.builtOn',
    'Built on {{upstream}}, open source by {{author}} ({{license}}): {{url}}',
    {
      upstream: FORK_UPSTREAM_CREDIT.name,
      author: FORK_UPSTREAM_CREDIT.author,
      license: FORK_UPSTREAM_CREDIT.license,
      url: FORK_UPSTREAM_CREDIT.url
    }
  )
}

/** Upstream's About options with the maker and the upstream credit added. */
export function forkAboutPanelOptions(
  options: Electron.AboutPanelOptionsOptions,
  platform: NodeJS.Platform
): Electron.AboutPanelOptionsOptions {
  const maker = forkBrandCompany()
  const company = maker ? `© ${maker}` : null
  const credit = forkUpstreamCreditLine()
  if (platform === 'linux') {
    // Linux shows copyright and website; upstream puts its GPU line in copyright.
    return {
      ...options,
      copyright: [company, options.copyright, credit].filter(Boolean).join('\n'),
      website: FORK_UPSTREAM_CREDIT.url
    }
  }
  return {
    ...options,
    ...(company ? { copyright: company } : {}),
    credits: [options.credits, credit].filter(Boolean).join('\n\n')
  }
}

/** Help menu: a separator and "Built on Orca, open source by Stably AI", opening the project. */
export function forkHelpCreditMenuItems(): Electron.MenuItemConstructorOptions[] {
  return [
    { type: 'separator' },
    {
      label: translateMain(
        'fork.credits.helpMenu',
        'Built on {{upstream}}, open source by {{author}}',
        { upstream: FORK_UPSTREAM_CREDIT.name, author: FORK_UPSTREAM_CREDIT.author }
      ),
      click: () => void shell.openExternal(FORK_UPSTREAM_CREDIT.url)
    }
  ]
}
