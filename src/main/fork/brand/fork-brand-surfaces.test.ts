// BAD-1950: every surface that names the product says Blackfish, and Help and About credit Orca,
// open source by Stably AI. Upstream's own menu builder, About options, main-process i18n (with a
// real non-English catalog) and English copy run here (CLI help: src/cli/fork/fork-brand-help.test.ts); only Electron is stood in. Fails
// when a known surface (menu labels, About, translated copy, help) says Orca again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  template: [] as Electron.MenuItemConstructorOptions[],
  openExternal: vi.fn()
}))
vi.mock('electron', () => ({
  app: { name: 'Blackfish', isPackaged: true, getName: () => 'Blackfish', on: vi.fn() },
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
  shell: { openExternal: electron.openExternal },
  webContents: { getFocusedWebContents: () => null }
}))

import { registerAppMenu } from '../../menu/register-app-menu'
import { createGpuAccelerationAboutPanelOptions } from '../../menu/gpu-acceleration-about-panel'
import { setMainUiLanguage, translateMain } from '../../i18n/main-i18n'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import {
  setForkBrandCloudProviderReader,
  setForkBrandCompanyForTests,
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

const CREDIT = 'Built on Orca, open source by Stably AI'

describe('Blackfish names itself and credits Orca (BAD-1950)', () => {
  let provider: ForkCloudProvider | undefined
  beforeEach(() => {
    setForkBrandEnabled(true)
    provider = undefined
    setForkBrandCloudProviderReader(() => provider)
  })
  afterEach(async () => {
    setForkBrandEnabled(false)
    setForkBrandCompanyForTests(undefined)
    setForkBrandCloudProviderReader(() => undefined)
    await setMainUiLanguage('en')
  })

  it.each(['darwin', 'linux', 'win32'] as const)(
    'the %s menu says Blackfish, and Help credits Orca',
    (platform) => {
      const template = buildMenu(platform)
      const all = labels(template)
      expect(all.filter((label) => ORCA.test(label))).toEqual([CREDIT])
      expect(all).toContain('About Blackfish')
      if (platform === 'darwin') {
        expect(all).toContain('Hide Blackfish')
      }
      const help = template.at(-1)!.submenu as Electron.MenuItemConstructorOptions[]
      const credit = help.find((item) => item.label === CREDIT)!
      credit.click!({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
      expect(electron.openExternal).toHaveBeenCalledWith('https://github.com/stablyai/orca')
    }
  )

  it.each(['darwin', 'linux'] as const)(
    'the %s About panel names the maker the build carries, credits Orca and keeps the GPU line',
    (platform) => {
      const about = (): string => {
        const options = createGpuAccelerationAboutPanelOptions({
          appName: 'Blackfish',
          appVersion: '1.2.3',
          platform,
          gpuFallbackActive: false,
          gpuFeatureStatus: { gpu_compositing: 'enabled' }
        })
        expect(options.applicationName).toBe('Blackfish')
        return `${options.copyright ?? ''}\n${options.credits ?? ''}`
      }
      const unnamed = about()
      expect(unnamed).not.toContain('©')
      setForkBrandCompanyForTests('Example Works')
      const text = about()
      expect(text).toContain('© Example Works')
      expect(text).toContain('GPU acceleration: Enabled')
      expect(text).toContain(
        'Built on Orca, open source by Stably AI (MIT License): https://github.com/stablyai/orca'
      )
      expect(unnamed).toContain('Built on Orca, open source by Stably AI')
    }
  )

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
