import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CLEAN_KEEP,
  cleanCheckoutArgs,
  devTag,
  devVersion,
  gateCommand,
  installFingerprint,
  installIsCurrent,
  macAssets,
  parseArgs,
  releasesToPrune
} from './dev-build.mjs'

describe('dev-build', () => {
  it('tags a commit with its first twelve characters', () => {
    expect(devTag('0123456789abcdef0123456789abcdef01234567')).toBe('dev-0123456789ab')
    expect(() => devTag('main')).toThrow('commit sha')
  })

  it('versions a dev build above the last release and below the next', () => {
    const tags = ['v1.4.281001', 'v1.4.281002', 'v1.4.280009']
    expect(devVersion('1.4.281', tags, 5123)).toBe('1.4.281003-dev.5123')
    expect(devVersion('1.4.282', tags, 5124)).toBe('1.4.282001-dev.5124')
    expect(() => devVersion('1.4.281', tags, 0)).toThrow('commit count')
  })

  it('parses the options and refuses unknown ones', () => {
    expect(parseArgs(['mac', '--publish', '--sha', 'abc']).publish).toBe(true)
    expect(parseArgs(['server', '--arch', 'arm64']).arch).toBe('arm64')
    expect(parseArgs(['mac']).remote).toBe('fork')
    expect(() => parseArgs(['mac', '--bogus'])).toThrow('Unknown argument')
    expect(() => parseArgs(['linux'])).toThrow('Usage')
    expect(() => parseArgs(['server', '--arch', 'ppc'])).toThrow('--arch')
    expect(() => parseArgs(['mac', '--sha'])).toThrow('needs a value')
  })

  it('uploads the feed file last and renames spaces to dashes', () => {
    const assets = macAssets([
      'latest-mac.yml',
      'Blackfish 1.0-arm64-mac.zip',
      'x.dmg',
      'Blackfish 1.0-arm64-mac.zip.blockmap'
    ])
    expect(assets.map((a) => a.uploadName)).toEqual([
      'Blackfish-1.0-arm64-mac.zip',
      'Blackfish-1.0-arm64-mac.zip.blockmap',
      'latest-mac.yml'
    ])
    expect(() => macAssets(['x.dmg'])).toThrow('latest-mac.yml')
  })

  it('prunes only old dev pre-releases', () => {
    const at = (n) => new Date(2026, 10, n).toISOString()
    const releases = [
      { tagName: 'dev-aaaaaaaaaaaa', isPrerelease: true, createdAt: at(1) },
      { tagName: 'dev-bbbbbbbbbbbb', isPrerelease: true, createdAt: at(2) },
      { tagName: 'dev-cccccccccccc', isPrerelease: true, createdAt: at(3) },
      { tagName: 'v1.4.281001', isPrerelease: false, createdAt: at(0) },
      { tagName: 'dev-notasha', isPrerelease: true, createdAt: at(0) },
      { tagName: 'dev-dddddddddddd', isPrerelease: false, createdAt: at(0) }
    ]
    expect(releasesToPrune(releases, 2)).toEqual(['dev-aaaaaaaaaaaa'])
    expect(releasesToPrune(releases, 3)).toEqual([])
  })

  it('queues behind the gate when it exists and not when told not to', () => {
    expect(gateCommand('node', ['a'], {}, () => true)).toEqual({
      command: 'gate',
      args: ['node', 'a']
    })
    expect(gateCommand('node', ['a'], {}, () => false)).toEqual({
      command: 'node',
      args: ['a']
    })
    expect(gateCommand('node', ['a'], { DEV_BUILD_NO_GATE: '1' }, () => true).command).toBe('node')
  })

  it('skips pnpm install only while the lockfiles, package files and patches are the same', () => {
    const tree = (lock, source) =>
      [
        `100644 blob ${lock}\tpnpm-lock.yaml`,
        `100644 blob aaa\tpackage.json`,
        `100644 blob bbb\tmobile/package.json`,
        `100644 blob ccc\tpatches/x.patch`,
        `100644 blob ${source}\tsrc/main/index.ts`
      ].join('\n')
    const tool = { node: 'v24.1.0', platform: 'darwin-arm64', pnpm: 'pnpm@12' }
    const before = installFingerprint(tree('111', 's1'), tool)
    expect(installFingerprint(tree('111', 's2'), tool)).toBe(before)
    expect(installFingerprint(tree('222', 's1'), tool)).not.toBe(before)
    expect(installFingerprint(tree('111', 's1'), { ...tool, node: 'v24.2.0' })).not.toBe(before)
    expect(installIsCurrent({ fingerprint: before, recorded: before, modulesPresent: true })).toBe(
      true
    )
    expect(installIsCurrent({ fingerprint: before, recorded: before, modulesPresent: false })).toBe(
      false
    )
    expect(installIsCurrent({ fingerprint: before, recorded: null, modulesPresent: true })).toBe(
      false
    )
  })

  // BAD-1981: a gitignored file a build reads (BAD-1950's icons) must not survive into the next build.
  it('cleans a reused worktree down to installed packages and compiler caches', () => {
    const repo = mkdtempSync(join(tmpdir(), 'dev-build-clean-'))
    try {
      const write = (file, text = 'x') => {
        mkdirSync(dirname(join(repo, file)), { recursive: true })
        writeFileSync(join(repo, file), text)
      }
      const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
      git('init', '-q')
      write('.gitignore', 'build/\nout/\nnode_modules/\n.build/\n*.generated.ts\n')
      write('src/a.ts')
      git('add', '.')
      git(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'a'
      )
      const kept = [
        'node_modules/pkg/index.js',
        'mobile/node_modules/pkg/index.js',
        'native/helper/.build/cache.o',
        'mobile/src/x.generated.ts'
      ]
      const gone = ['resources/brand/build/icon.ico', 'out/main/index.js', 'untracked.txt']
      for (const file of [...kept, ...gone]) {
        write(file)
      }
      git(...cleanCheckoutArgs())
      expect(kept.filter((file) => !existsSync(join(repo, file)))).toEqual([])
      expect(gone.filter((file) => existsSync(join(repo, file)))).toEqual([])
      expect(CLEAN_KEEP).toContain('node_modules')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})
