// BAD-1950, BAD-1953: every surface that names the product says Blackfish; About and Help put
// Blackfish and its maker first, and Orca, by Stably AI, gets one quiet line in About and its MIT
// notice behind Help > Acknowledgements and Licenses. Upstream's own menu builder, About options,
// main-process i18n (with a real non-English catalog) and English copy run here (CLI help:
// src/cli/fork/fork-brand-help.test.ts); only Electron is stood in. Fails when a known surface
// (menu labels, About, translated copy, help) says Orca again, or Help or About change order.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  template: [] as Electron.MenuItemConstructorOptions[],
  openExternal: vi.fn(),
  openPath: vi.fn(async (_file: string) => '')
}))
vi.mock('electron', () => ({
  // Not packaged: the acknowledgements open the repository root's notices file, as a source run does.
  app: {
    name: 'Blackfish',
    isPackaged: false,
    getName: () => 'Blackfish',
    getAppPath: () => process.cwd(),
    on: vi.fn()
  },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  MenuItem: class {
    constructor(readonly options: object) {}
  },
  Menu: {
    buildFromTemplate: (template: Electron.MenuItemConstructorOptions[]) => {
      electron.template = template
      return {}
    },
    setApplicationMenu: vi.fn(),
    getApplicationMenu: () => null
  },
  shell: { openExternal: electron.openExternal, openPath: electron.openPath },
  webContents: { getFocusedWebContents: () => null }
}))

import { registerAppMenu } from '../../menu/register-app-menu'
import { createGpuAccelerationAboutPanelOptions } from '../../menu/gpu-acceleration-about-panel'
import { setMainUiLanguage, translateMain } from '../../i18n/main-i18n'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import {
  forkBrandCompanyUrl,
  setForkBrandCloudProviderReader,
  setForkBrandCompanyForTests,
  setForkBrandCompanyUrlForTests,
  setForkBrandEnabled
} from '../../../shared/fork/brand/fork-brand'
import type { ForkCloudProvider } from '../../../shared/fork/stably-cloud'

const ORCA = /\bOrca\b/

function labels(items: readonly Electron.MenuItemConstructorOptions[] | undefined): string[] {
  return (items ?? []).flatMap((item) => [
    ...(item.label ? [item.label] : []),
    ...labels(item.submenu as Electron.MenuItemConstructorOptions[] | undefined)
  ])
}

function buildMenu(platform: NodeJS.Platform): Electron.MenuItemConstructorOptions[] {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    const noop = (): void => {}
    registerAppMenu({
      onOpenSettings: noop,
      onOpenWorktreePalette: noop,
      onOpenSetupGuide: noop,
      onOpenFeatureTour: noop,
      onOpenCrashReport: noop,
      onCheckForUpdates: noop,
      onZoomIn: noop,
      onZoomOut: noop,
      onZoomReset: noop,
      onToggleLeftSidebar: noop,
      onToggleRightSidebar: noop,
      onToggleAppearance: noop,
      onQuit: noop,
      onQuitAndStopAllSessions: noop,
      getAppearanceState: () => ({
        showTasksButton: true,
        showAutomationsButton: true,
        showMobileButton: true,
        showTitlebarAppName: true,
        statusBarVisible: true
      })
    } as Parameters<typeof registerAppMenu>[0])
  } finally {
    Object.defineProperty(process, 'platform', { value: original })
  }
  return electron.template
}

const MAKER = 'Example Works'
const MAKER_URL = 'https://maker.example.test/'
const GITHUB = 'https://github.com/saltyfireball/orca'
const NEW_ISSUE = 'https://github.com/saltyfireball/orca/issues/new'
const ACKNOWLEDGEMENTS = 'Acknowledgements and Licenses'

function helpMenu(platform: NodeJS.Platform): Electron.MenuItemConstructorOptions[] {
  const submenu = buildMenu(platform).at(-1)?.submenu
  if (!Array.isArray(submenu)) {
    throw new Error('the Help menu has no item list')
  }
  return submenu
}

/** Help's labels in order, a separator as '-'. */
function helpLabels(items: Electron.MenuItemConstructorOptions[]): string[] {
  return items.map((item) => (item.type === 'separator' ? '-' : (item.label ?? `<${item.role}>`)))
}

function click(items: Electron.MenuItemConstructorOptions[], label: string): void {
  const item = items.find((entry) => entry.label === label)!
  item.click!({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
}

describe('Blackfish names itself, first, and acknowledges Orca quietly (BAD-1950, BAD-1953)', () => {
  let provider: ForkCloudProvider | undefined
  beforeEach(() => {
    setForkBrandEnabled(true)
    provider = undefined
    setForkBrandCloudProviderReader(() => provider)
    electron.openExternal.mockClear()
    electron.openPath.mockClear()
  })
  afterEach(async () => {
    setForkBrandEnabled(false)
    setForkBrandCompanyForTests(undefined)
    setForkBrandCompanyUrlForTests(undefined)
    setForkBrandCloudProviderReader(() => undefined)
    await setMainUiLanguage('en')
  })

  it.each(['darwin', 'linux', 'win32'] as const)(
    'the %s menu says Blackfish and no label names Orca',
    (platform) => {
      const all = labels(buildMenu(platform))
      expect(all.filter((label) => ORCA.test(label))).toEqual([])
      expect(all).toContain('About Blackfish')
      if (platform === 'darwin') {
        expect(all).toContain('Hide Blackfish')
      }
    }
  )

  it.each(['darwin', 'linux', 'win32'] as const)(
    'the %s Help menu leads with Blackfish and ends with the acknowledgements',
    (platform) => {
      setForkBrandCompanyUrlForTests(MAKER_URL)
      const help = helpMenu(platform)
      // Upstream's own items keep their order between Blackfish's and the acknowledgements (off
      // macOS, About and Check for Updates, then the restart guard's items).
      const head = [
        'Blackfish Website',
        'Blackfish on GitHub',
        'Report an Issue',
        '-',
        'Report Crash...',
        '-',
        'Explore Blackfish',
        'Getting Started with Blackfish',
        ...(platform === 'darwin' ? [] : ['-', 'About Blackfish', 'Check for Updates...'])
      ]
      const order = helpLabels(help)
      expect(order.slice(0, head.length)).toEqual(head)
      expect(order.slice(-2)).toEqual(['-', ACKNOWLEDGEMENTS])
      expect(order.filter((label) => label === ACKNOWLEDGEMENTS)).toHaveLength(1)
      click(help, 'Blackfish Website')
      click(help, 'Blackfish on GitHub')
      click(help, 'Report an Issue')
      expect(electron.openExternal.mock.calls).toEqual([[MAKER_URL], [GITHUB], [NEW_ISSUE]])
    }
  )

  it('Help has no website item when the build names no maker website', () => {
    const help = helpMenu('darwin')
    expect(helpLabels(help).slice(0, 3)).toEqual(['Blackfish on GitHub', 'Report an Issue', '-'])
  })

  it('a maker website that is not an http(s) URL is never a link', () => {
    setForkBrandCompanyUrlForTests('javascript:alert(1)')
    expect(forkBrandCompanyUrl()).toBeNull()
    expect(helpLabels(helpMenu('darwin'))).not.toContain('Blackfish Website')
    setForkBrandCompanyUrlForTests(' https://maker.example.test ')
    expect(forkBrandCompanyUrl()).toBe('https://maker.example.test')
  })

  it("Acknowledgements and Licenses opens the bundled notices, Orca's MIT notice intact", async () => {
    click(helpMenu('darwin'), ACKNOWLEDGEMENTS)
    await vi.waitFor(() => expect(electron.openPath).toHaveBeenCalledTimes(1))
    const file = electron.openPath.mock.calls[0][0]
    expect(path.basename(file)).toBe('THIRD_PARTY_NOTICES.txt')
    const notices = readFileSync(file, 'utf8')
    const orca = notices.slice(0, notices.indexOf('T3 Code'))
    expect(orca).toContain('Orca by Stably AI (https://github.com/stablyai/orca)')
    expect(orca).toContain('MIT License')
    expect(orca).toContain('Copyright (c) 2026 Lovecast Inc.')
    expect(orca).toContain(
      'The above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.'
    )
    expect(electron.openExternal).not.toHaveBeenCalled()
  })

  function aboutOptions(platform: NodeJS.Platform): Electron.AboutPanelOptionsOptions {
    const options = createGpuAccelerationAboutPanelOptions({
      appName: 'Blackfish',
      appVersion: '1.2.3',
      platform,
      gpuFallbackActive: false,
      gpuFeatureStatus: { gpu_compositing: 'enabled' }
    })
    expect(options.applicationName).toBe('Blackfish')
    expect(options.applicationVersion).toBe('1.2.3')
    return options
  }

  // The year is the clock's, so the copyright is matched on its shape, not a read of the clock.
  const copyright = expect.stringMatching(new RegExp(`^\u00A9 \\d{4} ${MAKER}$`))

  it.each(['darwin', 'win32'] as const)(
    'the %s About panel: maker and website first, one small line for Orca',
    (platform) => {
      setForkBrandCompanyForTests(MAKER)
      setForkBrandCompanyUrlForTests(MAKER_URL)
      expect(aboutOptions(platform)).toEqual({
        applicationName: 'Blackfish',
        applicationVersion: '1.2.3',
        copyright,
        credits: `by ${MAKER}\n${MAKER_URL}\n\nGPU acceleration: Enabled\nBased on Orca by Stably AI`
      })
    }
  )

  it.each(['darwin', 'win32'] as const)(
    'the %s About panel without the maker defines has no maker, copyright or link',
    (platform) => {
      expect(aboutOptions(platform)).toEqual({
        applicationName: 'Blackfish',
        applicationVersion: '1.2.3',
        credits: 'GPU acceleration: Enabled\nBased on Orca by Stably AI'
      })
    }
  )

  it('the Linux About panel puts the maker in copyright and links the maker website', () => {
    setForkBrandCompanyForTests(MAKER)
    setForkBrandCompanyUrlForTests(MAKER_URL)
    expect(aboutOptions('linux')).toEqual({
      applicationName: 'Blackfish',
      applicationVersion: '1.2.3',
      copyright: expect.stringMatching(
        new RegExp(
          `^by ${MAKER}\n\u00A9 \\d{4} ${MAKER}\nGPU acceleration: Enabled\nBased on Orca by Stably AI$`
        )
      ),
      website: MAKER_URL
    })
    setForkBrandCompanyForTests(undefined)
    setForkBrandCompanyUrlForTests(undefined)
    expect(aboutOptions('linux')).toEqual({
      applicationName: 'Blackfish',
      applicationVersion: '1.2.3',
      copyright: 'GPU acceleration: Enabled\nBased on Orca by Stably AI',
      website: GITHUB
    })
  })

  it('a German catalog string names Blackfish; a host named Orca keeps its name', async () => {
    await setMainUiLanguage('de')
    const quit = translateMain(
      'tray.minimizeNotice.body',
      'Orca is still running in the system tray'
    )
    expect(quit).toContain('Blackfish')
    expect(quit).not.toMatch(ORCA)
    expect(
      translateMain('settings.about.servers.updateOne', 'Update {{name}}', { name: 'Orca Lab' })
    ).toContain('Orca Lab')
  })

  it('upstream cloud names stay Orca only while the provider is upstream’s', () => {
    const line = (): string =>
      translateMain('bots.slack.errors.signedOut', 'Sign in to Orca Cloud to connect Slack.')
    provider = 'orca'
    expect(line()).toBe('Sign in to Orca Cloud to connect Slack.')
    provider = 'blackfish'
    expect(line()).toBe('Sign in to Blackfish Cloud to connect Slack.')
    expect(
      translateMain('fork.digest.noDigest', 'No digest here: stock Orca or an older Blackfish')
    ).toBe('No digest here: stock Orca or an older Blackfish')
  })

  it('English copy without a catalog names Blackfish; an interpolated Orca stays', () => {
    expect(englishTranslate('x', 'Orca could not reach {{host}}.', { host: 'Orca-1' })).toBe(
      'Blackfish could not reach Orca-1.'
    )
  })
})
