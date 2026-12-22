// BAD-1950 (FORK.md "Blackfish art"): the desktop shows Blackfish's art, not Orca's. Fails when
// app code (or an upstream merge) points at upstream's Orca images again, when the brand modules or
// the builder overlay stop taking Blackfish's files, or when those files stop being Blackfish's.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FORK_BRAND_MARK_BODY } from '../../../shared/fork/brand/fork-brand-mark'
import { setForkBrandEnabled } from '../../../shared/fork/brand/fork-brand'

vi.mock('electron', () => ({ dialog: {}, Notification: class {} }))
const { forkBrandDialogOptions } = await import('./fork-native-brand-text')

const ROOT = process.cwd()
const read = (file: string): Buffer => readFileSync(path.join(ROOT, file))
const sha = (file: string): string => createHash('sha256').update(read(file)).digest('hex')

// Upstream's Orca art: the whale mark, its app tiles, previews, menu bar template and installer icons.
const UPSTREAM_ART = [
  'resources/logo.svg',
  'resources/icon.png',
  'resources/icon-dev.png',
  'resources/icon-dev-mac.png',
  'resources/app-icons/orca-watercolor.png',
  'resources/app-icons/orca-watercolor-mac.png',
  'resources/app-icons/orca-blue.png',
  'resources/tray/orca-menu-barTemplate.png',
  'resources/tray/orca-menu-barTemplate@2x.png',
  'resources/build/icon.icns',
  'resources/build/icon.ico',
  'resources/build/icon.png',
  'src/renderer/src/assets/app-icons/orca-watercolor-preview.webp',
  'src/renderer/src/assets/app-icons/orca-blue-preview.webp'
]
// The whale outline's first point, which upstream inlines in its SVG components.
const UPSTREAM_MARK_PATH = '177.81311'

// The app's ts/tsx/html under src (tests and fixtures aside) that name an image or inline the whale.
// Walked and matched in-process with no outside tool: GitHub's runners have no ripgrep.
function appSourceFiles(): string[] {
  const imageRef = /\.(png|svg|ico|icns|webp)\b/
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue
      }
      if (entry.isDirectory()) {
        walk(file)
      } else if (
        entry.isFile() &&
        /\.(ts|tsx|html)$/.test(entry.name) &&
        !/\.(test|fixture)\./.test(entry.name)
      ) {
        const text = read(file).toString()
        if (imageRef.test(text) || text.includes(UPSTREAM_MARK_PATH)) {
          files.push(file)
        }
      }
    }
  }
  walk('src')
  return files
}

/** Every image a file names in quotes, resolved from the repo root (`@/` is the renderer's src). */
function referencedArt(file: string, text: string): string[] {
  const refs = text.matchAll(/['"]([^'"\s]+\.(?:png|svg|ico|icns|webp))(?:\?[^'"]*)?['"]/g)
  return [...refs].map(([, ref]) => {
    if (ref.startsWith('@/')) {
      return path.join('src/renderer/src', ref.slice(2))
    }
    return ref.startsWith('.')
      ? path.relative(ROOT, path.resolve(ROOT, path.dirname(file), ref))
      : ref
  })
}

function importedFiles(moduleFile: string): string[] {
  const text = read(moduleFile).toString()
  return [...text.matchAll(/from '([^']+\.(?:png|svg|ico|icns|webp))(?:\?[^']*)?'/g)].map((m) =>
    path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, moduleFile)), m[1]))
  )
}

function pngSize(file: string): [number, number] {
  const png = read(file)
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

describe('Blackfish art', () => {
  it('app code never points at upstream Orca art or inlines its whale', () => {
    const upstream = new Set(UPSTREAM_ART)
    const offenders: string[] = []
    for (const file of appSourceFiles()) {
      const text = readFileSync(path.join(ROOT, file), 'utf8')
      for (const art of referencedArt(file, text)) {
        if (upstream.has(art)) {
          offenders.push(`${file}: ${art}`)
        }
      }
      if (text.includes(UPSTREAM_MARK_PATH)) {
        offenders.push(`${file}: upstream whale path`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('the brand modules take only Blackfish files, which are not upstream bytes', () => {
    const upstreamHashes = new Set(UPSTREAM_ART.map(sha))
    const files = [
      ...importedFiles('src/main/fork/brand/fork-brand-icons.ts'),
      ...importedFiles('src/renderer/src/fork/brand/fork-brand-art.ts')
    ]
    expect(files.length).toBeGreaterThanOrEqual(8)
    for (const file of files) {
      expect(file.startsWith('resources/fork/brand/'), file).toBe(true)
      expect(existsSync(path.join(ROOT, file)), file).toBe(true)
      expect(upstreamHashes.has(sha(file)), file).toBe(false)
    }
  })

  it('the mark files are the generated Blackfish mark', () => {
    for (const file of ['blackfish-mark.svg', 'blackfish-mark-color.svg']) {
      const svg = read(`resources/fork/brand/${file}`).toString()
      expect(svg).toContain(`d="${FORK_BRAND_MARK_BODY}"`)
      expect(svg).not.toContain(UPSTREAM_MARK_PATH)
    }
    expect(read('resources/fork/brand/blackfish-mark.svg').toString()).toContain('fill="#ffffff"')
  })

  it('the builder overlay packages Blackfish icons on macOS, Windows and Linux', () => {
    const config = createRequire(import.meta.url)(
      path.join(ROOT, 'config/scripts/fork/electron-builder.fork.config.cjs')
    )
    expect(config.mac.icon).toBe('resources/fork/brand/build/icon.icns')
    expect(config.linux.icon).toBe('resources/fork/brand/build/icon.icns')
    expect(config.win.icon).toBe('resources/fork/brand/build/icon.ico')
    expect(read(config.mac.icon).subarray(0, 4).toString()).toBe('icns')
    expect(sha(config.mac.icon)).not.toBe(sha('resources/build/icon.icns'))
    const ico = read(config.win.icon)
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(5)
    expect(sha(config.win.icon)).not.toBe(sha('resources/build/icon.ico'))
    // A `build/` ignore rule kept both out of the first commit, so CI could not build the app.
    const tracked = execFileSync('git', ['ls-files', '--', config.mac.icon, config.win.icon], {
      cwd: ROOT,
      encoding: 'utf8'
    })
    expect(tracked.split('\n').filter(Boolean).sort()).toEqual([config.mac.icon, config.win.icon])
  })

  it('the menu bar template keeps the size macOS expects', () => {
    expect(pngSize('resources/fork/brand/tray/blackfish-menu-barTemplate.png')).toEqual([22, 14])
    expect(pngSize('resources/fork/brand/tray/blackfish-menu-barTemplate@2x.png')).toEqual([44, 28])
  })
})

describe('native dialog text', () => {
  afterEach(() => setForkBrandEnabled(false))

  it('names Blackfish in a dialog built in code, keeping a folder named Orca', () => {
    setForkBrandEnabled(true)
    const window = { id: 1 }
    expect(forkBrandDialogOptions(window)).toBe(window)
    // BAD-2045: a window has a `title` too; copied, Electron read it as the options (an empty OK box).
    class Window {
      get title(): string {
        return 'Orca'
      }
    }
    const parent = new Window()
    expect(forkBrandDialogOptions(parent)).toBe(parent)
    expect(
      forkBrandDialogOptions({
        type: 'warning',
        title: 'Orca',
        message: 'Quit Orca?',
        detail: 'Orca keeps /Users/someone/Orca/notes.',
        buttons: ['Quit Orca', 'Cancel'],
        checkboxLabel: "Don't ask Orca again",
        defaultPath: '/tmp/Orca'
      })
    ).toEqual({
      type: 'warning',
      title: 'Blackfish',
      message: 'Quit Blackfish?',
      detail: 'Blackfish keeps /Users/someone/Orca/notes.',
      buttons: ['Quit Blackfish', 'Cancel'],
      checkboxLabel: "Don't ask Blackfish again",
      defaultPath: '/tmp/Orca'
    })
  })
})
