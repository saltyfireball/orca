// BAD-2065: the Windows section of the release notes follows how the attached installers were
// signed, through the build workflow's own record step and windows-publish.sh.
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
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const repoRoot = resolve(import.meta.dirname, '../../..')
const windows = parse(
  readFileSync(resolve(repoRoot, '.github/workflows/fork-windows-build.yml'), 'utf8')
)
const steps = windows.jobs['build-windows'].steps
const recordStep = steps.find((step) => step.name === 'Record how the installer was signed')
const PUBLISHER = 'Example Signer, LLC'
const UNSIGNED_WARNING = 'choose More info, then Run anyway'

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function publishSetup() {
  const root = mkdtempSync(join(tmpdir(), 'fork-win-notes-'))
  dirs.push(root)
  const bin = join(root, 'bin')
  const dist = join(root, 'dist')
  mkdirSync(bin)
  mkdirSync(dist)
  const body = join(root, 'body.md')
  const uploads = join(root, 'uploads.txt')
  writeFileSync(body, 'Card notes\n')
  const stub = (name, script) => {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${script}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  // Only the network is stood in for: gh, npm, and the read of the published feed.
  stub(
    'gh',
    `case "$2" in
  upload) printf '%s\\n' "$@" >>"${uploads}" ;;
  view) cat "${body}" ;;
  edit) cp "\${@: -1}" "${body}" ;;
  *) exit 2 ;;
esac`
  )
  stub('npm', 'exit 0')
  stub(
    'node',
    `case "$1" in */windows-update-feed.mjs) exit 0 ;; esac\nexec "${process.execPath}" "$@"`
  )
  const env = { PATH: `${bin}:${process.env.PATH}` }

  const build = (arch, mode, publisher = '') => {
    const suffix = arch === 'arm64' ? '-arm64' : ''
    writeFileSync(join(dist, `blackfish-windows-setup${suffix}.exe`), 'pe')
    // The step writes to dist under the repository; run its command from this test's own root.
    const command = recordStep.run.replace('config/scripts/fork', import.meta.dirname)
    return spawnSync('bash', ['-c', command], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env, ARCH: arch, SIGNING_MODE: mode, FORK_WIN_PUBLISHER_NAME: publisher }
    })
  }
  const publish = () =>
    spawnSync('bash', [resolve(import.meta.dirname, 'windows-publish.sh'), '1.4.313001', dist], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...env, GITHUB_REPOSITORY: 'example/fork', RUNNER_TEMP: root }
    })
  return { build, publish, body: () => readFileSync(body, 'utf8'), uploads }
}

describe('Windows release notes', () => {
  it('the build records its own signing mode after the checks and uploads the record', () => {
    expect(recordStep.env.SIGNING_MODE).toBe('${{ steps.signing.outputs.mode }}')
    expect(recordStep.env.FORK_WIN_PUBLISHER_NAME).toBe('${{ secrets.FORK_WIN_PUBLISHER_NAME }}')
    const names = steps.map((step) => step.name)
    const at = names.indexOf(recordStep.name)
    expect(at).toBeGreaterThan(names.indexOf('Install, start and uninstall the app'))
    expect(names[at + 1]).toBe('Upload the installer')
    expect(steps[at + 1].with.path).toContain('dist/blackfish-windows-signing-*.json')
  })

  it('a signed build is described as signed, by its publisher, once', () => {
    const { build, publish, body } = publishSetup()
    for (const arch of ['x64', 'arm64']) {
      const recorded = build(arch, 'azure', PUBLISHER)
      expect(recorded.status, recorded.stderr).toBe(0)
      expect(recorded.stdout).not.toContain('Example Signer')
    }
    const first = publish()
    expect(first.status, first.stderr).toBe(0)
    expect(first.stdout + first.stderr).not.toContain('Example Signer')
    const notes = body()
    expect(notes).toMatch(/^Card notes\n/)
    expect(notes).toContain(
      '`blackfish-windows-setup.exe` and `blackfish-windows-setup-arm64.exe` are code-signed by `Example Signer, LLC`'
    )
    expect(notes).not.toContain('not code-signed')
    expect(notes).not.toContain(UNSIGNED_WARNING)
    expect(publish().status).toBe(0)
    expect(body()).toBe(notes)
  })

  it('an unsigned build keeps the SmartScreen warning', () => {
    const { build, publish, body } = publishSetup()
    expect(build('x64', 'unsigned').status).toBe(0)
    const result = publish()
    expect(result.status, result.stderr).toBe(0)
    expect(body()).toContain('`blackfish-windows-setup.exe` is not code-signed.')
    expect(body()).toContain(UNSIGNED_WARNING)
    expect(body()).not.toContain('setup-arm64.exe')
  })

  it('describes each installer by its own build when only one is signed', () => {
    const { build, publish, body } = publishSetup()
    build('x64', 'azure', PUBLISHER)
    build('arm64', 'unsigned')
    expect(publish().status).toBe(0)
    expect(body()).toContain('- `blackfish-windows-setup.exe` is code-signed by')
    expect(body()).toContain('- `blackfish-windows-setup-arm64.exe` is not code-signed.')
  })

  it('refuses a signed build with no publisher, and attaches nothing without a record', () => {
    const { build, publish, body, uploads } = publishSetup()
    const refused = build('x64', 'azure', ' ')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('FORK_WIN_PUBLISHER_NAME')
    expect(publish().status).not.toBe(0)
    expect(existsSync(uploads)).toBe(false)
    expect(body()).toBe('Card notes\n')
  })
})
