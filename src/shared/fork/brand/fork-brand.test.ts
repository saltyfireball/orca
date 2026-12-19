// BAD-1950: what the brand rewrite changes and what it keeps, and the HTML titles shown before the
// window title sync runs. Fails when a page's <title> says Orca again.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  forkBrandText,
  forkBrandTextKeeping,
  setForkBrandCloudProviderReader,
  setForkBrandEnabled
} from './fork-brand'
import { createOrcaI18n } from '../../i18n/orca-i18n-instance'

const REPO = path.resolve(import.meta.dirname, '../../../..')

describe('the Blackfish brand rewrite (BAD-1950)', () => {
  beforeEach(() => setForkBrandEnabled(true))
  afterEach(() => {
    setForkBrandEnabled(false)
    setForkBrandCloudProviderReader(() => undefined)
  })

  it('names the product and keeps commands, identifiers and upstream references', () => {
    expect(forkBrandText('Orca’s window. Quit Orca? Orca-Konto')).toBe(
      'Blackfish’s window. Quit Blackfish? Blackfish-Konto'
    )
    const kept = [
      'run `orca open`',
      'ORCA_CLOUD_API_URL',
      'OrcaLogo',
      'orca.dev',
      '~/Library/Application Support/Orca Fork',
      'stock Orca',
      "Upstream Orca's hosts"
    ]
    for (const text of kept) {
      expect(forkBrandText(text)).toBe(text)
    }
    expect(forkBrandText('From stock Orca to Orca, then upstream Orca Cloud and Orca')).toBe(
      'From stock Orca to Blackfish, then upstream Orca Cloud and Blackfish'
    )
  })

  it('keeps upstream service names only while the provider is upstream’s', () => {
    const text = 'Sign in to Orca Cloud with your Orca account to use Orca Relay in Orca.'
    setForkBrandCloudProviderReader(() => 'orca')
    expect(forkBrandText(text)).toBe(
      'Sign in to Orca Cloud with your Orca account to use Orca Relay in Blackfish.'
    )
    setForkBrandCloudProviderReader(() => 'blackfish')
    expect(forkBrandText(text)).toBe(
      'Sign in to Blackfish Cloud with your Blackfish account to use Blackfish Relay in Blackfish.'
    )
  })

  it('keeps an interpolated value verbatim, and short values cannot split the name', () => {
    expect(forkBrandTextKeeping('Orca reached Orca Lab', ['Orca Lab'])).toBe(
      'Blackfish reached Orca Lab'
    )
    expect(forkBrandTextKeeping('Orca saved ca', ['ca'])).toBe('Blackfish saved ca')
  })

  it('runs in every translation of a shared i18n instance, Trans-style defaults included', () => {
    const { i18n, translate } = createOrcaI18n({
      loadCatalog: () => undefined,
      englishResources: {}
    })
    expect(translate('menu.about', 'About Orca')).toBe('About Blackfish')
    expect(i18n.t('x.y', { defaultValue: 'Open <0>Orca</0> on {{host}}', host: 'Orca-2' })).toBe(
      'Open <0>Blackfish</0> on Orca-2'
    )
    expect(translate('fork.credits.builtOn', 'Built on Orca')).toBe('Built on Orca')
  })

  it('keeps a long pasted report verbatim in a translation that names it (BAD-1994)', () => {
    const { i18n } = createOrcaI18n({ loadCatalog: () => undefined, englishResources: {} })
    const header = [
      'Orca Mobile connection diagnostics',
      'Generated: 2026-01-02T03:04:05.678Z',
      'App: Orca Mobile 0.0.1 · ios 1.2',
      'Host Orca version: 1.0.0-dev.1',
      'Host: sample-host.example.test',
      'Endpoint: 203.0.113.7:6768 (relay) [wss://relay.example.test/a?b=c|d*e+f$g^h{1}\\i]'
    ].join('\n')
    // Electron's V8 refused the old RegExp split from about 50k characters, Bun's (this runner) from 1M.
    const log = Array.from(
      { length: 30_000 },
      (_, n) => `[${n}] 03:04:05.${n % 1000} Orca socket (try ${n}) -> 198.51.100.${n % 255}/x?`
    ).join('\n')
    const report = `${header}\n${log}`
    const shown = i18n.t('x.sent', { defaultValue: 'Orca sent {{text}} to Orca', text: report })
    expect(shown).toBe(`Blackfish sent ${report} to Blackfish`)
  })

  it.each(['index.html', 'popout.html', 'space.html', 'web-index.html'])(
    "src/renderer/%s's title says Blackfish",
    (file) => {
      const html = readFileSync(path.join(REPO, 'src/renderer', file), 'utf8')
      const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? ''
      expect(title).toMatch(/^Blackfish\b/)
    }
  )
})
