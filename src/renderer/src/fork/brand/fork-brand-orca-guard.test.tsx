// @vitest-environment happy-dom
// BAD-1985 (FORK.md "Orca only in Acknowledgements and Licenses"): Orca is named only in the
// Acknowledgements and Licenses notices, where a person picks Orca Cloud as a provider, and in
// agent-facing text naming the `orca` command. Fails when the sidebar account menu, the feedback
// dialog, the usage share post or Project secrets link to or name upstream's docs, Discord or X
// again, when About credits Orca again, when the Settings About card loses its Acknowledgements and
// Licenses link, or when a bare toast, an IPC error or a terminal notice shows Orca.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setForkBrandEnabled } from '../../../../shared/fork/brand/fork-brand'
import { FORK_LINKS } from '../../../../shared/fork/brand/fork-links'
import { displayIpcErrorMessage, extractIpcErrorMessage } from '../../runtime/errors/ipc-error'
import { brandToasterText, watchForkBrandToasterText } from './fork-brand-toaster-text'
import { ForkAboutCredits } from './ForkAboutCredits'

const SRC = path.resolve(__dirname, '../../../..')
const read = (file: string): string => readFileSync(path.join(SRC, file), 'utf8')

// Upstream's community links and the old About credit, which no app surface may offer.
const UPSTREAM_COMMUNITY = [
  'discord.gg/fzjDKHxv8Q',
  'x.com/orca_build',
  '@orca_build',
  'Based on Orca',
  'Built on Orca'
]

function appSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue
    }
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      appSourceFiles(full, out)
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|fixture|d)\.tsx?$/.test(entry.name) &&
      !/fixture/.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

describe('Orca only in Acknowledgements and Licenses', () => {
  afterEach(() => {
    setForkBrandEnabled(false)
    vi.resetModules()
  })

  it("no app source offers upstream's Discord, X or the old About credit", () => {
    const hits = appSourceFiles(SRC).flatMap((file) => {
      const text = readFileSync(file, 'utf8')
      return UPSTREAM_COMMUNITY.filter((needle) => text.includes(needle)).map(
        (needle) => `${path.relative(SRC, file)}: ${needle}`
      )
    })
    expect(hits).toEqual([])
  })

  it('the account menu links Blackfish docs, releases and GitHub, never Orca', () => {
    const menu = read('renderer/src/components/sidebar/chrome/HelpMenuItems.tsx')
    expect(menu).toContain('const DOCS_URL = FORK_LINKS.docs')
    expect(menu).toContain('const CHANGELOG_URL = FORK_LINKS.releases')
    expect(menu).toContain('const GITHUB_URL = FORK_LINKS.github')
    expect(menu).not.toMatch(/orca\.dev|stablyai\/orca|Orca Docs|Orca Discord|Orca on X/)
    expect(FORK_LINKS.docs).toBe(`${FORK_LINKS.github}#readme`)
  })

  it('the feedback dialog, the usage share post and Project secrets name no Orca', () => {
    for (const file of [
      'renderer/src/components/sidebar/sidebar-feedback/SidebarFeedbackDialog.tsx',
      'renderer/src/components/stats/ShareUsageButton.tsx',
      'renderer/src/components/settings/repository/project/ProjectSecretsSection.tsx'
    ]) {
      expect(read(file), file).not.toMatch(/Orca Docs|Orca Discord|Orca on X|stablyai\/orca/)
    }
  })

  it('About credits no Orca; the Settings card ends with Acknowledgements and Licenses', () => {
    const about = read('main/fork/brand/fork-about-panel.ts')
    expect(about).not.toMatch(/fork\.credits\.|Based on/)
    const markup = renderToStaticMarkup(<ForkAboutCredits />)
    expect(markup).toContain('Acknowledgements and Licenses')
    expect(markup).not.toMatch(/\bOrca\b|Stably/)
  })

  it('a bare toast(text) names Blackfish; a folder named Orca stays', async () => {
    setForkBrandEnabled(true)
    const toaster = document.createElement('div')
    document.body.append(toaster)
    const stop = watchForkBrandToasterText(toaster)
    const toast = document.createElement('li')
    toast.innerHTML =
      '<div data-title>Update Orca on this host.</div><div data-description>Orca could not read /srv/Orca/notes.</div>'
    toaster.append(toast)
    await vi.waitFor(() =>
      expect(toaster.textContent).toBe(
        'Update Blackfish on this host.Blackfish could not read /srv/Orca/notes.'
      )
    )
    // React updates a shown text node in place; that is branded too.
    const title = toast.querySelector('[data-title]')!.firstChild!
    title.nodeValue = 'Restart Orca to finish.'
    await vi.waitFor(() => expect(title.nodeValue).toBe('Restart Blackfish to finish.'))
    stop()
    toaster.remove()
    const text = document.createTextNode('Orca')
    brandToasterText(text)
    expect(text.nodeValue).toBe('Blackfish')
  })

  it('an English IPC error shown to a person names Blackfish', () => {
    setForkBrandEnabled(true)
    const wrapped =
      "Error invoking remote method 'x': Error: This server runs an older Orca that cannot add accounts."
    expect(displayIpcErrorMessage(wrapped)).toBe(
      'This server runs an older Blackfish that cannot add accounts.'
    )
    expect(extractIpcErrorMessage(new Error('Orca could not read /srv/Orca'), 'fallback')).toBe(
      'Blackfish could not read /srv/Orca'
    )
  })

  it("the terminal's skipped-output notices name Blackfish", async () => {
    setForkBrandEnabled(true)
    vi.resetModules()
    const limits =
      await import('../../components/terminal-pane/pty-connection/output-restore/hidden-output-restore-limits')
    const queue =
      await import('../../lib/pane-manager/terminal-output/pane-terminal-output-queue-registry')
    for (const notice of [
      limits.HIDDEN_OUTPUT_RESTORE_UNAVAILABLE_WARNING,
      limits.PARK_REVEAL_NO_HOST_IMAGE_WARNING,
      queue.BACKGROUND_BACKLOG_WARNING,
      queue.FOREGROUND_BACKLOG_WARNING
    ]) {
      expect(notice).toContain('[Blackfish ')
      expect(notice).not.toMatch(/\bOrca\b/)
    }
  })
})
