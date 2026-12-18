// @vitest-environment happy-dom
// BAD-1950 (FORK.md "Blackfish art"): the landing page (the first screen after startup), the share
// card and the phone preview's top bar draw Blackfish's mark and name. Fails when one of them shows
// the Orca whale, upstream's logo file or the word Orca again, or a toast built from an English
// literal says Orca.
import { renderToStaticMarkup } from 'react-dom/server'
import { toast } from 'sonner'
import { afterEach, describe, expect, it } from 'vitest'
import { setForkBrandEnabled } from '../../../../shared/fork/brand/fork-brand'
import { FORK_BRAND_MARK_BODY } from '../../../../shared/fork/brand/fork-brand-mark'
import { LandingBrand } from '../../components/onboarding/landing/landing-layout'
import { OrcaLogo as ShareCardLogo } from '../../components/stats/share-card-utils'
import { FORK_BRAND_MARK_COLOR_URL, FORK_BRAND_MARK_URL } from './fork-brand-art'
import { installForkBrandToasts } from './fork-brand-toasts'

const UPSTREAM_MARK_PATH = '177.81311'

function expectBlackfish(markup: string): void {
  expect(markup).not.toMatch(/\bOrca\b|\bORCA\b/)
  expect(markup).not.toContain(UPSTREAM_MARK_PATH)
  expect(markup).not.toContain('logo.svg')
}

describe('Blackfish surfaces', () => {
  afterEach(() => setForkBrandEnabled(false))

  it('the landing page shows the Blackfish mark and name', () => {
    const markup = renderToStaticMarkup(<LandingBrand />)
    expectBlackfish(markup)
    const page = document.createElement('div')
    page.innerHTML = markup
    expect(page.querySelector('img')?.getAttribute('src')).toBe(FORK_BRAND_MARK_COLOR_URL)
    expect(page.querySelector('h1')?.textContent).toBe('Blackfish')
    // Vite inlines a small SVG as a data URL; a file URL would name the Blackfish file.
    for (const url of [FORK_BRAND_MARK_COLOR_URL, FORK_BRAND_MARK_URL]) {
      const svg = decodeURIComponent(url)
      expect(svg.includes(FORK_BRAND_MARK_BODY) || svg.includes('blackfish-mark')).toBe(true)
    }
  })

  it('the share card draws the Blackfish mark', () => {
    const markup = renderToStaticMarkup(<ShareCardLogo />)
    expectBlackfish(markup)
    expect(markup).toContain(FORK_BRAND_MARK_BODY)
  })

  it('a toast from an English literal names Blackfish, a folder named Orca stays', () => {
    setForkBrandEnabled(true)
    installForkBrandToasts()
    const id = toast.error('Update Orca on this host.', {
      description: 'Orca could not read /srv/Orca/notes.'
    })
    const shown = toast.getToasts().find((item) => item.id === id)
    expect(shown).toMatchObject({
      title: 'Update Blackfish on this host.',
      description: 'Blackfish could not read /srv/Orca/notes.'
    })
  })
})
