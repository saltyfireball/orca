// BAD-1943: the Windows build of Blackfish: its builder options, its update feed check and its
// place in the release workflow.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { checkManifest, windowsFeedNames } from './windows-update-feed.mjs'

const require = createRequire(import.meta.url)
const {
  WINDOWS_AZURE_SIGNING_ENV,
  checkAuthenticode,
  forkWindowsAzureSignOptions,
  forkWindowsInstallerArtifactName,
  forkWindowsOptions,
  forkWindowsSingleFileExeResources,
  planForkWindowsSigning,
  prepareForkWindowsPackage,
  signForkWindowsSingleFileExes,
  signerCommonName
} = require('./windows-fork-build.cjs')

const repoRoot = resolve(import.meta.dirname, '../../..')
const feedScript = resolve(import.meta.dirname, 'windows-update-feed.mjs')
const AZURE = {
  FORK_WIN_AZURE_TENANT_ID: 'tenant',
  FORK_WIN_AZURE_CLIENT_ID: 'client',
  FORK_WIN_AZURE_CLIENT_SECRET: 'secret',
  FORK_WIN_AZURE_ENDPOINT: 'https://example.codesigning.azure.net/',
  FORK_WIN_AZURE_ACCOUNT: 'example-account',
  FORK_WIN_AZURE_PROFILE: 'example-profile',
  FORK_WIN_PUBLISHER_NAME: 'Example Person'
}
const UPSTREAM_WIN = {
  executableName: 'Orca',
  signtoolOptions: { sign: () => undefined, publisherName: ['Upstream Signer'] },
  extraResources: []
}

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Windows signing', () => {
  it('is unsigned with no secret, Azure with all of them, and refuses a part', () => {
    expect(planForkWindowsSigning({})).toEqual({ mode: 'unsigned', missing: [] })
    expect(planForkWindowsSigning(AZURE)).toEqual({ mode: 'azure', missing: [] })
    const partial = { ...AZURE, FORK_WIN_AZURE_PROFILE: ' ' }
    expect(planForkWindowsSigning(partial).missing).toEqual(['FORK_WIN_AZURE_PROFILE'])
    expect(() => forkWindowsAzureSignOptions(partial)).toThrow(/FORK_WIN_AZURE_PROFILE/)
    expect(Object.keys(AZURE).sort()).toEqual([...WINDOWS_AZURE_SIGNING_ENV].sort())
  })

  it('names no publisher unsigned, so installs accept unsigned updates, and keeps the inert hook', () => {
    const win = forkWindowsOptions(UPSTREAM_WIN, ['notices'], {})
    expect(win.signtoolOptions).toEqual({ sign: UPSTREAM_WIN.signtoolOptions.sign })
    expect(win.azureSignOptions).toBeUndefined()
    expect(win.extraResources).toEqual(['notices'])
    expect(win.executableName).toBe('Orca')
  })

  it('signs through Azure with the fork publisher, never upstream signtool options', () => {
    const win = forkWindowsOptions(UPSTREAM_WIN, [], AZURE)
    expect(win.signtoolOptions).toBeUndefined()
    expect(win.azureSignOptions).toEqual({
      publisherName: 'Example Person',
      endpoint: 'https://example.codesigning.azure.net/',
      codeSigningAccountName: 'example-account',
      certificateProfileName: 'example-profile'
    })
  })

  it('the mode command fails a partial set and prints the mode', () => {
    const script = resolve(import.meta.dirname, 'windows-fork-build.cjs')
    const env = { PATH: process.env.PATH }
    const none = spawnSync(process.execPath, [script, 'mode'], { env, encoding: 'utf8' })
    expect(none.status).toBe(0)
    expect(none.stdout.trim()).toBe('mode=unsigned')
    const part = spawnSync(process.execPath, [script, 'mode'], {
      env: { ...env, FORK_WIN_AZURE_TENANT_ID: 'tenant' },
      encoding: 'utf8'
    })
    expect(part.status).toBe(1)
    expect(part.stderr).toContain('FORK_WIN_AZURE_CLIENT_ID')
  })
})

// BAD-1973
describe('Authenticode check', () => {
  const PUBLISHER = 'Example Signer, LLC'
  const SUBJECT = 'CN="Example Signer, LLC", O="Example Signer, LLC", L=Springfield, S=Ohio, C=US'
  const good = (file) => ({ file, status: 'Valid', subject: SUBJECT, timestamped: true })

  it('reads the CN of a .NET subject, quoted or not', () => {
    expect(signerCommonName(SUBJECT)).toBe(PUBLISHER)
    expect(signerCommonName('O=Other, CN=Plain Name, C=US')).toBe('Plain Name')
    expect(signerCommonName('CN="Say ""hi"" Ltd", C=US')).toBe('Say "hi" Ltd')
    expect(signerCommonName('O=No Common Name')).toBeNull()
    expect(signerCommonName(null)).toBeNull()
  })

  it('passes valid, timestamped files signed by the publisher, never printing its name', () => {
    const { lines, problems } = checkAuthenticode([good('Orca.exe'), good('setup.exe')], PUBLISHER)
    expect(problems).toEqual([])
    expect(lines[0]).toMatch(/^file\s+status\s+signer CN\s+timestamp$/)
    expect(lines[1]).toMatch(/^Orca\.exe\s+Valid\s+\(publisher\)\s+yes$/)
    expect(lines.join('\n')).not.toContain('Example Signer')
  })

  it('fails each kind of miss', () => {
    const rows = [
      { file: 'a.exe', status: 'NotSigned', subject: null, timestamped: false },
      { ...good('b.exe'), subject: 'CN=Someone Else, C=US' },
      { ...good('c.exe'), timestamped: false },
      { ...good('d.exe'), status: 'HashMismatch' },
      { file: 'e.exe', status: 'Missing', subject: null, timestamped: false },
      { ...good('f.exe'), subject: 'CN=Example Signer, C=US' }
    ]
    expect(checkAuthenticode(rows, PUBLISHER).problems).toEqual([
      'a.exe: status NotSigned',
      'a.exe: signer none, not the publisher',
      'a.exe: no timestamp',
      'b.exe: signer CN Someone Else, not the publisher',
      'c.exe: no timestamp',
      'd.exe: status HashMismatch',
      'e.exe: status Missing',
      'f.exe: signer CN Example Signer, not the publisher'
    ])
  })

  it('fails with no publisher or no files', () => {
    expect(checkAuthenticode([good('a.exe')], ' ').problems).toContain(
      'FORK_WIN_PUBLISHER_NAME is not set'
    )
    expect(checkAuthenticode([], PUBLISHER).problems).toEqual(['no file to check'])
  })

  it('the authenticode command prints the table and fails on a problem', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fork-win-authenticode-'))
    dirs.push(dir)
    const script = resolve(import.meta.dirname, 'windows-fork-build.cjs')
    const run = (rows) => {
      const file = join(dir, 'rows.json')
      writeFileSync(file, `\uFEFF${JSON.stringify(rows)}`)
      return spawnSync(process.execPath, [script, 'authenticode', file], {
        env: { PATH: process.env.PATH, FORK_WIN_PUBLISHER_NAME: PUBLISHER },
        encoding: 'utf8'
      })
    }
    const ok = run(good('Orca.exe'))
    expect(ok.status, ok.stderr).toBe(0)
    expect(ok.stdout).toContain('1 file(s) checked, 0 problem(s)')
    const bad = run([good('Orca.exe'), { ...good('x.exe'), timestamped: false }])
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain('::error::Authenticode: x.exe: no timestamp')
  })
})

describe('single-file executables', () => {
  it('lists the upstream single-file .exe resources electron-builder copies unsigned', () => {
    const upstream = require('../../electron-builder.config.cjs')
    const listed = forkWindowsSingleFileExeResources(upstream.win.extraResources)
    expect(listed).toEqual(
      expect.arrayContaining([
        'bin/orca.exe',
        'bin/orca-agent-hook.exe',
        'agent-browser-win32-x64.exe'
      ])
    )
    expect(
      forkWindowsSingleFileExeResources([
        { from: 'dir', to: 'bin', filter: ['x.exe'] },
        { from: 'a/tool.EXE', to: 'bin/tool.exe' },
        'b/plain.exe',
        { from: 'c/readme.txt', to: 'readme.txt' }
      ])
    ).toEqual(['bin/tool.exe', 'b/plain.exe'])
  })

  it('afterPack signs them through the packager in Azure mode only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fork-win-single-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'resources', 'bin'), { recursive: true })
    writeFileSync(join(dir, 'resources', 'bin', 'tool.exe'), 'pe')
    const resources = [
      { from: 'x/tool.exe', to: 'bin/tool.exe' },
      { from: 'x/absent.exe', to: 'bin/absent.exe' }
    ]
    const calls = []
    const packager = (azureSignOptions) => ({
      platformSpecificBuildOptions: { azureSignOptions },
      signIf: async (file) => calls.push(file)
    })
    expect(
      await signForkWindowsSingleFileExes({ appOutDir: dir, packager: packager() }, resources)
    ).toEqual([])
    const signed = await signForkWindowsSingleFileExes(
      { appOutDir: dir, packager: packager({ publisherName: 'x' }) },
      resources
    )
    expect(signed).toEqual([join(dir, 'resources', 'bin', 'tool.exe')])
    expect(calls).toEqual(signed)
  })
})

describe('signed orcad template', () => {
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  const LOCK = 'node_modules/node-pty/build/Release/journal-file-lock.exe'

  // A packaged app whose template exe was signed by the copy (its bytes no longer match).
  function packagedApp(extraTemplateFile) {
    const appOutDir = mkdtempSync(join(tmpdir(), 'fork-win-template-'))
    dirs.push(appOutDir)
    const template = join(appOutDir, 'resources', 'orcad-template')
    const target = join(template, 'targets', 'win32-arm64')
    mkdirSync(join(target, 'node_modules/node-pty/build/Release'), { recursive: true })
    mkdirSync(join(appOutDir, 'resources', 'bin'), { recursive: true })
    writeFileSync(join(target, LOCK), 'signed lock')
    writeFileSync(join(target, 'orcad.node'), 'addon')
    writeFileSync(join(appOutDir, 'resources', 'bin', 'tool.exe'), 'pe')
    if (extraTemplateFile) {
      writeFileSync(join(target, extraTemplateFile), 'stray')
    }
    const manifest = {
      targets: {
        'win32-arm64': { files: { [LOCK]: sha('unsigned lock'), 'orcad.node': sha('build') } }
      }
    }
    writeFileSync(join(template, 'orcad-template.json'), JSON.stringify(manifest))
    return { appOutDir, manifestPath: join(template, 'orcad-template.json') }
  }

  const context = (appOutDir, events, azure = true) => ({
    appOutDir,
    packager: {
      platformSpecificBuildOptions: {
        azureSignOptions: azure ? { publisherName: 'x' } : undefined
      },
      signIf: async (file) => events.push(`sign ${file}`)
    }
  })
  const RESOURCES = [{ from: 'x/tool.exe', to: 'bin/tool.exe' }]

  it('signs the single-file executables, then reseals only the signed template executables', async () => {
    const { appOutDir, manifestPath } = packagedApp()
    const events = []
    const result = await prepareForkWindowsPackage(context(appOutDir, events), RESOURCES)
    expect(events).toEqual([`sign ${join(appOutDir, 'resources', 'bin', 'tool.exe')}`])
    expect(result.resealed).toEqual([`targets/win32-arm64/${LOCK}`])
    const files = JSON.parse(readFileSync(manifestPath, 'utf8')).targets['win32-arm64'].files
    expect(files[LOCK]).toBe(sha('signed lock'))
    // Not an executable: still the build hash, for upstream's verify to judge.
    expect(files['orcad.node']).toBe(sha('build'))
  })

  it('refuses an executable the manifest does not list', async () => {
    const { appOutDir } = packagedApp('stray.exe')
    await expect(prepareForkWindowsPackage(context(appOutDir, []), RESOURCES)).rejects.toThrow(
      /stray\.exe is not a template manifest entry/
    )
  })

  it('leaves an unsigned build alone', async () => {
    const { appOutDir, manifestPath } = packagedApp()
    const before = readFileSync(manifestPath, 'utf8')
    const events = []
    expect(await prepareForkWindowsPackage(context(appOutDir, events, false), RESOURCES)).toEqual({
      signed: [],
      resealed: []
    })
    expect(events).toEqual([])
    expect(readFileSync(manifestPath, 'utf8')).toBe(before)
  })
})

// The overlay reads the target from argv when it loads, as electron-builder runs it.
function loadOverlay(args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fork-win-overlay-'))
  dirs.push(dir)
  const probe = join(dir, 'probe.cjs')
  writeFileSync(
    probe,
    `const c = require(${JSON.stringify(resolve(import.meta.dirname, 'electron-builder.fork.config.cjs'))})
process.stdout.write(JSON.stringify({ name: c.extraMetadata.name ?? null, productName: c.extraMetadata.productName,
  appId: c.appId, artifactName: c.nsis.artifactName, win: { publisher: c.win.signtoolOptions?.publisherName ?? null,
  azure: c.win.azureSignOptions ?? null, exe: c.win.executableName } }))`
  )
  const env0 = { PATH: process.env.PATH, HOME: process.env.HOME, ...env }
  const result = spawnSync(process.execPath, [probe, ...args], {
    cwd: repoRoot,
    env: env0,
    encoding: 'utf8'
  })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

describe('builder overlay', () => {
  it('a --win build installs to its own folder, as Blackfish, with no upstream publisher', () => {
    const config = loadOverlay(['--win'])
    expect(config).toEqual({
      name: 'blackfish',
      productName: 'Blackfish',
      appId: 'com.saltyfireball.orca',
      artifactName: 'blackfish-windows-setup.${ext}',
      win: { publisher: null, azure: null, exe: 'Orca' }
    })
    const arm = loadOverlay(['--win', '--arm64'], { ORCA_WINDOWS_ARM64_BUILD: '1' })
    expect(arm.artifactName).toBe('blackfish-windows-setup-arm64.${ext}')
    expect(forkWindowsInstallerArtifactName(true)).toBe(arm.artifactName)
  })

  it('a Mac build keeps the package name and never reads the Windows signing env', () => {
    const config = loadOverlay(['--mac'], { FORK_WIN_AZURE_TENANT_ID: 'only-one' })
    expect(config.name).toBeNull()
    expect(config.productName).toBe('Blackfish')
  })
})

function fakeDist(version, arch) {
  const dir = mkdtempSync(join(tmpdir(), 'fork-win-feed-'))
  dirs.push(dir)
  const { built } = windowsFeedNames(arch)
  const installer =
    arch === 'arm64' ? 'blackfish-windows-setup-arm64.exe' : 'blackfish-windows-setup.exe'
  const bytes = Buffer.from(`installer ${arch} ${version}`.repeat(1000))
  writeFileSync(join(dir, installer), bytes)
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  writeFileSync(
    join(dir, built),
    `version: ${version}\nfiles:\n  - url: ${installer}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${installer}\nsha512: ${sha512}\nreleaseDate: '2026-12-17T00:00:00.000Z'\n`
  )
  return dir
}

describe('update feed', () => {
  it('names the manifest each arch writes and the one the app reads', () => {
    expect(windowsFeedNames('x64')).toEqual({
      built: 'latest.yml',
      read: 'stable.yml',
      channel: 'stable'
    })
    expect(windowsFeedNames('arm64').read).toBe('stable-arm64.yml')
    expect(() => windowsFeedNames('ia32')).toThrow()
  })

  it('flags a wrong version or installer name', () => {
    const info = {
      version: '1.0.1',
      files: [{ url: 'orca-windows-setup.exe', sha512: 'x', size: 1 }]
    }
    expect(checkManifest(info, { version: '1.0.2', arch: 'x64' }).problems).toEqual([
      'version is 1.0.1, expected 1.0.2',
      'names orca-windows-setup.exe, expected blackfish-windows-setup.exe'
    ])
  })

  it.each(['x64', 'arm64'])(
    'stage writes the stable copy and electron-updater reads it (%s)',
    (arch) => {
      const dir = fakeDist('1.4.313001', arch)
      const result = spawnSync(process.execPath, [feedScript, 'stage', dir, '1.4.313001', arch], {
        cwd: repoRoot,
        encoding: 'utf8'
      })
      expect(result.status, result.stderr).toBe(0)
      const { built, read } = windowsFeedNames(arch)
      expect(readFileSync(join(dir, read), 'utf8')).toBe(readFileSync(join(dir, built), 'utf8'))
      expect(result.stdout).toContain(`electron-updater read ${read}: version 1.4.313001`)
    }
  )

  it('stage refuses an installer whose bytes differ from the manifest', () => {
    const dir = fakeDist('1.4.313001', 'x64')
    writeFileSync(join(dir, 'blackfish-windows-setup.exe'), 'other bytes')
    const result = spawnSync(process.execPath, [feedScript, 'stage', dir, '1.4.313001', 'x64'], {
      cwd: repoRoot,
      encoding: 'utf8'
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('size differs')
    expect(existsSync(join(dir, 'stable.yml'))).toBe(false)
  })
})

describe('workflows', () => {
  const read = (path) => readFileSync(resolve(repoRoot, path), 'utf8')
  const sync = parse(read('.github/workflows/fork-sync.yml'))
  const windows = parse(read('.github/workflows/fork-windows-build.yml'))

  it('fork-sync builds Windows for each release and attaches it after build-mac publishes', () => {
    expect(sync.jobs['build-windows'].uses).toBe('./.github/workflows/fork-windows-build.yml')
    expect(sync.jobs['build-windows'].if).toBe(sync.jobs['build-mac'].if)
    expect(sync.jobs['build-windows'].with.orcad_template).toBe(true)
    expect(sync.jobs['publish-windows'].needs).toEqual(['sync', 'build-mac', 'build-windows'])
  })

  it('runs only on hosted Windows runners, never the release runners', () => {
    const job = windows.jobs['build-windows']
    expect(job['runs-on']).toBe('${{ matrix.os }}')
    expect(job.strategy.matrix.include.map((entry) => entry.os)).toEqual([
      'windows-2022',
      'windows-11-arm'
    ])
    const runsOn = read('.github/workflows/fork-windows-build.yml').match(/^\s*(runs-on|os):.*$/gm)
    expect(runsOn.join('\n')).not.toMatch(/self-hosted|blackfish-release/)
  })

  it('checks signatures after packaging and after install, in signed mode only', () => {
    const steps = windows.jobs['build-windows'].steps
    const names = steps.map((step) => step.name)
    const check = steps.find((step) => step.name === 'Check the Authenticode signatures')
    expect(check.if).toBe("steps.signing.outputs.mode == 'azure'")
    expect(check.run).toContain('windows-authenticode-check.ps1')
    expect(names.indexOf('Check the Authenticode signatures')).toBe(
      names.indexOf('Package the installer') + 1
    )
    const install = steps.find((step) => step.name === 'Install, start and uninstall the app')
    expect(install.run).toMatch(
      /SIGNING_MODE -eq 'azure'\) \{\s+\S*windows-authenticode-check\.ps1/
    )
  })

  it('the workflow guard keeps it enabled', () => {
    expect(read('config/scripts/fork/fork-workflow-guard.sh')).toContain(
      'KEEP_WINDOWS=".github/workflows/fork-windows-build.yml"'
    )
  })
})
