// BAD-1936: the app icon the real Expo config names exists for every design option, each iOS icon is
// 1024x1024, the main icon has no alpha (App Store Connect refuses one that has), and prebuild's
// AppIcon set gets the light, dark and tinted files byte for byte.
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

type IconFiles = Record<'light' | 'dark' | 'tinted' | 'adaptive' | 'notification', string>

const require = createRequire(import.meta.url)
const { getConfig } = require(
  require.resolve('@expo/config', { paths: [require.resolve('expo')] })
) as {
  getConfig(
    root: string,
    options: { skipSDKVersionRequirement: boolean }
  ): { exp: { icon?: string; ios?: { icon?: unknown } } }
}
const icon = require('../../../plugins/fork/blackfish-app-icon.js') as {
  BLACKFISH_ICON_OPTION: string
  BLACKFISH_ICON_OPTIONS: string[]
  blackfishIconFiles(option?: string): IconFiles
  placeIosIcons(appIconSet: string, projectRoot: string, files: IconFiles): void
}
const MOBILE_ROOT = join(import.meta.dirname, '..', '..', '..')
const PNG_SIGNATURE = '89504e470d0a1a0a'

/** Width, height and whether the PNG can carry alpha (an alpha colour type or a tRNS chunk). */
function readPng(file: string) {
  const bytes = readFileSync(join(MOBILE_ROOT, file))
  expect(bytes.subarray(0, 8).toString('hex'), `${file} is not a PNG`).toBe(PNG_SIGNATURE)
  const colorType = bytes[25]
  let hasTransparencyChunk = false
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    if (type === 'tRNS') {
      hasTransparencyChunk = true
    }
    if (type === 'IEND') {
      break
    }
    at += 12 + length
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    hasAlpha: colorType === 4 || colorType === 6 || hasTransparencyChunk
  }
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

describe('Blackfish app icon', () => {
  it('is what the real Expo config names, on iOS for light, dark and tinted', () => {
    const files = icon.blackfishIconFiles()
    const { exp } = getConfig(MOBILE_ROOT, { skipSDKVersionRequirement: true })
    expect(icon.BLACKFISH_ICON_OPTIONS).toContain(icon.BLACKFISH_ICON_OPTION)
    expect(exp.icon).toBe(files.light)
    expect(exp.ios?.icon).toEqual({ light: files.light, dark: files.dark, tinted: files.tinted })
  })

  it.each(icon.BLACKFISH_ICON_OPTIONS)('option %s has every file, iOS ones 1024x1024', (option) => {
    const files = icon.blackfishIconFiles(option)
    for (const appearance of ['light', 'dark', 'tinted'] as const) {
      const png = readPng(files[appearance])
      expect([png.width, png.height], `${files[appearance]}`).toEqual([1024, 1024])
    }
    expect(readPng(files.light).hasAlpha, `${files.light} has an alpha channel`).toBe(false)
    expect(readPng(files.adaptive).width).toBe(1024)
    readPng(files.notification)
  })

  it('puts the light, dark and tinted files in the AppIcon set as they are', () => {
    const files = icon.blackfishIconFiles()
    const set = mkdtempSync(join(tmpdir(), 'blackfish-appicon-'))
    try {
      const names = ['App-Icon.png', 'App-Icon-dark.png', 'App-Icon-tinted.png']
      const images = [
        { filename: names[0], idiom: 'universal' },
        { filename: names[1], appearances: [{ appearance: 'luminosity', value: 'dark' }] },
        { filename: names[2], appearances: [{ appearance: 'luminosity', value: 'tinted' }] }
      ]
      writeFileSync(join(set, 'Contents.json'), JSON.stringify({ images }))
      for (const name of names) {
        copyFileSync(join(MOBILE_ROOT, files.adaptive), join(set, name))
      }
      icon.placeIosIcons(set, MOBILE_ROOT, files)
      expect(names.map((name) => sha256(join(set, name)))).toEqual(
        [files.light, files.dark, files.tinted].map((file) => sha256(join(MOBILE_ROOT, file)))
      )
      writeFileSync(join(set, 'Contents.json'), JSON.stringify({ images: images.slice(0, 2) }))
      expect(() => icon.placeIosIcons(set, MOBILE_ROOT, files)).toThrow(/no tinted icon/)
    } finally {
      rmSync(set, { recursive: true, force: true })
    }
  })
})
