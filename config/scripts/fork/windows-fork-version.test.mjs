// BAD-1943: a fork version's patch (313001) exceeds a 16-bit Windows version field, so every
// numeric Windows version (the Rust executables' PE block, the NSIS installer's VIProductVersion)
// takes M.m.p.N, and the release paths build at a fork-shaped version.
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { windowsRustExecutableFileVersion } from '../native-build/windows/windows-rust-executable-build.mjs'
import { nextForkVersion } from './fork-version.mjs'

const require = createRequire(import.meta.url)
const { pinWindowsInstallerVersion, windowsNumericVersion } = require('./windows-fork-version.cjs')
const { AppInfo } = require('app-builder-lib/out/appInfo')

const repoRoot = resolve(import.meta.dirname, '../../..')
const read = (path) => readFileSync(resolve(repoRoot, path), 'utf8')
const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})
const tempDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('windowsNumericVersion', () => {
  it('maps a fork release to M.m.p.N and keeps an upstream version as M.m.p.0', () => {
    expect(windowsNumericVersion('1.4.313001')).toBe('1.4.313.1')
    expect(windowsNumericVersion('1.4.252999')).toBe('1.4.252.999')
    expect(windowsNumericVersion('1.4.313')).toBe('1.4.313.0')
    expect(windowsNumericVersion('1.4.313001-local.20261217.abc1234')).toBe('1.4.313.1')
    expect(windowsNumericVersion('2.0.0')).toBe('2.0.0.0')
  })

  it('refuses what Windows cannot hold even mapped', () => {
    for (const bad of ['', 'v1.4.313001', '1.4', '1.70000.1', '70000.0.1', '1.4.65536000', null]) {
      expect(() => windowsNumericVersion(bad), String(bad)).toThrow(
        /Invalid Windows executable version/
      )
    }
  })

  it('sorts releases the same way as their fork versions, across bases', () => {
    const versions = [
      '1.4.312',
      '1.4.312001',
      '1.4.312004',
      '1.4.312999',
      '1.4.313',
      '1.4.313001',
      '1.4.313002',
      '1.4.314001',
      '1.5.1',
      '1.5.1001'
    ]
    const numeric = versions.map((version) => windowsNumericVersion(version).split('.').map(Number))
    for (let i = 1; i < numeric.length; i += 1) {
      const [a, b] = [numeric[i - 1], numeric[i]]
      const order = a.findIndex((field, index) => field !== b[index])
      expect(order, `${versions[i - 1]} < ${versions[i]}`).toBeGreaterThanOrEqual(0)
      expect(a[order], `${versions[i - 1]} < ${versions[i]}`).toBeLessThan(b[order])
    }
  })

  it("is the Rust executables' file version, so a release version no longer fails build:native", () => {
    expect(windowsRustExecutableFileVersion('1.4.313001')).toBe('1.4.313.1')
    expect(() => windowsRustExecutableFileVersion('1.4.313001.1')).toThrow()
  })

  it('the CLI prints the mapped version and fails on a bad one', () => {
    const script = resolve(import.meta.dirname, 'windows-fork-version.cjs')
    const ok = spawnSync(process.execPath, [script, '1.4.313001'], { encoding: 'utf8' })
    expect(ok.status).toBe(0)
    expect(ok.stdout).toBe('1.4.313.1\n')
    const bad = spawnSync(process.execPath, [script, '1.4.99999999'], { encoding: 'utf8' })
    expect(bad.status).not.toBe(0)
  })
})

describe('the NSIS installer version', () => {
  it('electron-builder stamps the mapped version once the overlay pins it', () => {
    const appInfo = new AppInfo(
      { metadata: { version: '1.4.313001', productName: 'Example' }, config: {} },
      null,
      null
    )
    // Unpinned, electron-builder writes the patch whole, which no 16-bit field holds.
    expect(appInfo.getVersionInWeirdWindowsForm()).toBe('1.4.313001.0')
    expect(pinWindowsInstallerVersion(appInfo)).toBe('1.4.313.1')
    expect(appInfo.getVersionInWeirdWindowsForm()).toBe('1.4.313.1')
    // The app version itself is untouched.
    expect(appInfo.version).toBe('1.4.313001')
  })

  it('the overlay pins it before a Windows pack and runs upstream beforePack for every platform', () => {
    const dir = tempDir('fork-win-version-')
    const probe = join(dir, 'probe.cjs')
    writeFileSync(
      probe,
      `const upstream = require(${JSON.stringify(resolve(repoRoot, 'config/electron-builder.config.cjs'))})
const calls = []
upstream.beforePack = (context) => { calls.push(context.electronPlatformName) }
const c = require(${JSON.stringify(resolve(import.meta.dirname, 'electron-builder.fork.config.cjs'))})
const { AppInfo } = require(${JSON.stringify(require.resolve('app-builder-lib/out/appInfo'))})
const out = {}
for (const platform of ['win32', 'darwin']) {
  const appInfo = new AppInfo({ metadata: { version: '1.4.313001', productName: 'Example' }, config: {} }, null, null)
  c.beforePack({ electronPlatformName: platform, packager: { appInfo } })
  out[platform] = appInfo.getVersionInWeirdWindowsForm()
}
process.stdout.write(JSON.stringify({ out, calls }))`
    )
    const result = spawnSync(process.execPath, [probe, '--win'], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      encoding: 'utf8'
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      out: { win32: '1.4.313.1', darwin: '1.4.313001.0' },
      calls: ['win32', 'darwin']
    })
  })
})

describe('the Windows workflows', () => {
  const build = parse(read('.github/workflows/fork-windows-build.yml'))
  const attach = parse(read('.github/workflows/fork-windows-attach.yml'))
  const sync = parse(read('.github/workflows/fork-sync.yml'))
  const steps = build.jobs['build-windows'].steps
  const step = (name) => steps.find((entry) => entry.name === name)

  it('a test build defaults to a fork-shaped version, whose patch no 16-bit field holds', () => {
    expect(build.on.workflow_dispatch.inputs.version.default).toBe('')
    const stamp = step('Stamp the version').run
    expect(stamp).toContain('config/scripts/fork/fork-version.mjs')
    expect(stamp).toContain('config/scripts/fork/windows-fork-version.cjs')
    const { version } = JSON.parse(read('package.json'))
    const testVersion = nextForkVersion(version, [])
    expect(Number(testVersion.split('.')[2])).toBeGreaterThan(65535)
    expect(windowsNumericVersion(testVersion)).toBe(`${version}.1`)
  })

  it('the smoke test reads the mapped version from the installer and the CLI launcher', () => {
    const smoke = step('Install, start and uninstall the app')
    expect(smoke.env.WINDOWS_VERSION).toBe('${{ steps.version.outputs.windows_version }}')
    expect(smoke.run).toContain('Get-NumericVersion $installer')
    expect(smoke.run).toContain('Get-NumericVersion $cli')
  })

  it("a release run waits for its own template; an attach takes the release run's", () => {
    expect(step('Wait for the orcad deployment template').if).toBe(
      'inputs.orcad_template && !inputs.template_run_id'
    )
    const download = step('Download the orcad deployment template')
    expect(download.with['run-id']).toBe('${{ inputs.template_run_id || github.run_id }}')
    expect(attach.jobs.build.uses).toBe('./.github/workflows/fork-windows-build.yml')
    expect(attach.jobs.build.with).toEqual({
      ref: '${{ github.sha }}',
      version: '${{ needs.check.outputs.version }}',
      orcad_template: true,
      template_run_id: '${{ inputs.template_run_id }}'
    })
  })

  // BAD-2006: the attach check reads which commit the run's template was built from.
  it("fork-sync's template job names the commit it built in an artifact the attach check reads", () => {
    const job = sync.jobs['orcad-template-fork']
    expect(job.steps[0].with.ref).toBe('${{ needs.sync.outputs.sha }}')
    const marker = job.steps.find(
      (entry) => entry.with?.name === 'orcad-template-fork-commit-${{ needs.sync.outputs.sha }}'
    )
    expect(marker.with['retention-days']).toBe(7)
    const template = job.steps.find((entry) => entry.with?.name === 'orcad-template-fork')
    expect(template.with['retention-days']).toBe(7)
    expect(job.steps.indexOf(marker)).toBeGreaterThan(job.steps.indexOf(template))
    expect(read('config/scripts/fork/windows-attach-check.sh')).toContain(
      'marker=orcad-template-fork-commit-'
    )
  })

  it('fork-sync and the attach publish through the same script; only publish can write', () => {
    const script = 'bash config/scripts/fork/windows-publish.sh "$FORK_VERSION" windows'
    const runs = (job) => job.steps.map((entry) => entry.run).filter(Boolean)
    expect(runs(sync.jobs['publish-windows'])).toContain(script)
    expect(runs(attach.jobs.publish)).toContain(script)
    expect(attach.jobs.publish.needs).toEqual(['check', 'build'])
    expect(attach.permissions).toEqual({ contents: 'read' })
    expect(attach.jobs.check.permissions.contents).toBe('read')
    expect(attach.jobs.build.permissions.contents).toBe('read')
    expect(Object.keys(attach.on)).toEqual(['workflow_dispatch'])
  })

  it('the workflow guard keeps the attach enabled', () => {
    expect(read('config/scripts/fork/fork-workflow-guard.sh')).toContain(
      'KEEP_WINDOWS_ATTACH=".github/workflows/fork-windows-attach.yml"'
    )
  })
})

// windows-attach-check.sh against a throwaway repo and a stand-in gh that answers from files.
describe('windows-attach-check.sh', () => {
  // runInfo and markers may be functions of the tag's commit, which exists only once the repo does.
  // artifacts counts the live orcad-template-fork artifacts; markers names the commits the run's
  // orcad-template-fork-commit-SHA artifacts record (BAD-2006).
  function setup({ release, run: runInfo, artifacts, markers = [], extraCommit = false }) {
    const dir = tempDir('fork-win-attach-')
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, 'config/scripts/fork'), { recursive: true })
    writeFileSync(
      join(repo, 'config/scripts/fork/windows-fork-version.cjs'),
      read('config/scripts/fork/windows-fork-version.cjs')
    )
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
      expect(result.status, result.stderr).toBe(0)
      return result.stdout.trim()
    }
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    git('config', 'commit.gpgsign', 'false')
    git('config', 'tag.gpgsign', 'false')
    git('add', '.')
    git('commit', '-q', '-m', 'release')
    git('tag', 'v1.4.313001')
    const tagSha = git('rev-parse', 'v1.4.313001^{commit}')
    const at = (value) => (typeof value === 'function' ? value(tagSha) : value)
    if (extraCommit) {
      writeFileSync(join(repo, 'fix.txt'), 'fix\n')
      git('add', 'fix.txt')
      git('commit', '-q', '-m', 'the version fix')
    }
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(dir, 'release.json'), JSON.stringify(release))
    writeFileSync(join(dir, 'run.json'), JSON.stringify(at(runInfo)))
    const listed = [
      { name: 'orcad-template', expired: false },
      ...Array.from({ length: artifacts }, () => ({ name: 'orcad-template-fork', expired: false })),
      { name: 'orcad-template-fork', expired: true },
      ...at(markers).map((sha) => ({ name: `orcad-template-fork-commit-${sha}`, expired: false }))
    ]
    writeFileSync(join(dir, 'artifacts.txt'), JSON.stringify({ artifacts: listed }))
    // Answers the three calls the check makes; a missing release fails as gh does.
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env bash
case "$2" in
  */releases/tags/*) [ -s "${dir}/release.json" ] && [ "$(cat "${dir}/release.json")" != null ] || exit 1; cat "${dir}/release.json" ;;
  */artifacts*) cat "${dir}/artifacts.txt" ;;
  */actions/runs/*) cat "${dir}/run.json" ;;
  *) exit 2 ;;
esac
`
    )
    chmodSync(join(bin, 'gh'), 0o755)
    const run = (env = {}) =>
      spawnSync('bash', [resolve(import.meta.dirname, 'windows-attach-check.sh')], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'example/fork',
          TAG: 'v1.4.313001',
          TEMPLATE_RUN_ID: '123',
          GITHUB_OUTPUT: join(dir, 'output.txt'),
          GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
          ...env
        }
      })
    return { dir, run, git, tagSha }
  }
  const PUBLISHED = { draft: false, assets: [{ name: 'blackfish-macos-arm64.dmg' }] }
  // The release run, dispatched at the tag's commit.
  const SYNC_RUN = (tagSha) => ({ path: '.github/workflows/fork-sync.yml', head_sha: tagSha })
  const OTHER_SHA = 'f'.repeat(40)

  it('passes a published release with no Windows assets, dispatched on the tag, with a live template', () => {
    const { dir, run, git } = setup({ release: PUBLISHED, run: SYNC_RUN, artifacts: 1 })
    const result = run({ GITHUB_REF: 'refs/tags/v1.4.313001' })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(readFileSync(join(dir, 'output.txt'), 'utf8')).toBe('version=1.4.313001\n')
    expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain(
      `built at its own commit ${git('rev-parse', 'v1.4.313001^{commit}')}`
    )
  })

  // BAD-1970: the installers are the tag's own code, never commits made after it.
  it('refuses a ref ahead of the tag, and a run dispatched on anything but the tag', () => {
    const ahead = setup({ release: PUBLISHED, run: SYNC_RUN, artifacts: 1, extraCommit: true })
    const refused = ahead.run({ GITHUB_REF: 'refs/heads/main' })
    expect(refused.status).toBe(1)
    expect(refused.stdout).toContain(
      `${ahead.git('rev-parse', 'HEAD')} is not v1.4.313001 (${ahead.git('rev-parse', 'v1.4.313001^{commit}')})`
    )
    expect(refused.stdout).toContain('dispatch the workflow on the tag (--ref v1.4.313001)')
    expect(existsSync(join(ahead.dir, 'output.txt'))).toBe(false)
    // At the tag's commit, but dispatched on a branch that points there.
    const onBranch = setup({ release: PUBLISHED, run: SYNC_RUN, artifacts: 1 })
    const branch = onBranch.run({ GITHUB_REF: 'refs/heads/main' })
    expect(branch.status).toBe(1)
    expect(branch.stdout).toContain('Dispatched on refs/heads/main, not refs/tags/v1.4.313001')
  })

  it('refuses a release that already has a Windows installer, a draft, or none at all', () => {
    const withWindows = {
      ...PUBLISHED,
      assets: [...PUBLISHED.assets, { name: 'blackfish-windows-setup.exe' }]
    }
    expect(setup({ release: withWindows, run: SYNC_RUN, artifacts: 1 }).run().stdout).toContain(
      'already has Windows installers'
    )
    const draft = setup({ release: { ...PUBLISHED, draft: true }, run: SYNC_RUN, artifacts: 1 })
    expect(draft.run().stdout).toContain('is a draft')
    const none = setup({ release: null, run: SYNC_RUN, artifacts: 1 })
    expect(none.run().stdout).toContain('No published release')
  })

  // BAD-2006: the template shipped is the one built from the tag's commit.
  describe('the template run', () => {
    const DISPATCHED_ELSEWHERE = () => ({
      path: '.github/workflows/fork-sync.yml',
      head_sha: OTHER_SHA
    })

    it('passes the release run that built the tag, by its marker or, before markers, its head_sha', () => {
      const marked = setup({
        release: PUBLISHED,
        run: SYNC_RUN,
        artifacts: 1,
        markers: (sha) => [sha]
      })
      expect(marked.run({ GITHUB_REF: 'refs/tags/v1.4.313001' }).status).toBe(0)
      // A run that merged upstream first was dispatched at another commit and built the merge.
      const merged = setup({
        release: PUBLISHED,
        run: DISPATCHED_ELSEWHERE,
        artifacts: 1,
        markers: (sha) => [sha]
      })
      const result = merged.run({ GITHUB_REF: 'refs/tags/v1.4.313001' })
      expect(result.status, result.stdout + result.stderr).toBe(0)
      expect(readFileSync(join(merged.dir, 'summary.md'), 'utf8')).toContain(
        'with the orcad template run 123 built from it'
      )
      const legacy = setup({ release: PUBLISHED, run: SYNC_RUN, artifacts: 1 })
      expect(legacy.run({ GITHUB_REF: 'refs/tags/v1.4.313001' }).status).toBe(0)
    })

    it("refuses another run's template, naming both commits", () => {
      const before = setup({ release: PUBLISHED, run: DISPATCHED_ELSEWHERE, artifacts: 1 })
      const refused = before.run({ GITHUB_REF: 'refs/tags/v1.4.313001' })
      expect(refused.status).toBe(1)
      expect(refused.stdout).toContain(
        `::error::Run 123 ran at ${OTHER_SHA}, not v1.4.313001's commit ${before.tagSha}: pass the fork-sync run that released v1.4.313001`
      )
      expect(existsSync(join(before.dir, 'output.txt'))).toBe(false)
      // Dispatched at the tag's commit, but it merged upstream and built the merge.
      const builtOther = setup({
        release: PUBLISHED,
        run: SYNC_RUN,
        artifacts: 1,
        markers: [OTHER_SHA]
      })
      const other = builtOther.run({ GITHUB_REF: 'refs/tags/v1.4.313001' })
      expect(other.status).toBe(1)
      expect(other.stdout).toContain(
        `Run 123 built its orcad template from ${OTHER_SHA}, not v1.4.313001's commit ${builtOther.tagSha}`
      )
    })
  })

  it("refuses a ref without the tag, another workflow's run, an expired template and a bad tag", () => {
    const { run, git } = setup({ release: PUBLISHED, run: SYNC_RUN, artifacts: 1 })
    git('checkout', '-q', '--orphan', 'elsewhere')
    git('commit', '-q', '-m', 'unrelated')
    git('tag', 'v1.4.313002')
    git('checkout', '-q', 'main')
    expect(run({ TAG: 'v1.4.313002' }).stdout).toContain('is not v1.4.313002')
    expect(run({ TAG: '1.4.313001' }).stdout).toContain('must be vM.m.p')
    expect(run({ TEMPLATE_RUN_ID: 'latest' }).stdout).toContain('must be a run id')
    const other = setup({
      release: PUBLISHED,
      run: { path: '.github/workflows/ci.yml' },
      artifacts: 1
    })
    expect(other.run().stdout).toContain('is not a fork-sync run')
    const expired = setup({ release: PUBLISHED, run: SYNC_RUN, artifacts: 0 })
    expect(expired.run().stdout).toContain('no unexpired orcad-template-fork')
  })
})
