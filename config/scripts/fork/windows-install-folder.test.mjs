// BAD-2112: a new Windows install defaults to Programs\blackfish, never stock Orca's Programs\Orca.
// electron-builder names an assisted installer's folder after the product file name, which both
// share. Read here from the real overlay, electron-builder and NSIS files, so the release preflight
// (no Windows) fails first; the Windows build checks the installed result.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const repoRoot = resolve(import.meta.dirname, '../../..')
const requireFromRoot = createRequire(join(repoRoot, 'package.json'))
const requireFromBuilder = createRequire(requireFromRoot.resolve('electron-builder'))
const builderIndex = requireFromBuilder.resolve('app-builder-lib')
const template = (name) =>
  readFileSync(join(dirname(builderIndex), '../templates/nsis', name), 'utf8')
const nsis = (name) => readFileSync(join(repoRoot, 'config/nsis', name), 'utf8')

let dir
let installer
let defines

// The defines left at the end of an include, outside macros, as makensis reads it.
function readDefines(file, found) {
  let macro = false
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^\s*!macro\s/.test(line)) {
      macro = true
    } else if (/^\s*!macroend\b/.test(line)) {
      macro = false
    }
    const include = /^\s*!include "\$\{__FILEDIR__\}\\([^"]+)"/.exec(line)
    const define = /^\s*!define (?:\/redef )?(\w+) "([^"]*)"/.exec(line)
    if (!macro && include) {
      readDefines(resolve(dirname(file), include[1].replaceAll('\\', '/')), found)
    } else if (!macro && define) {
      found[define[1]] = define[2].replace(/\$\{(\w+)\}/g, (all, name) => found[name] ?? all)
    }
  }
  return found
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-win-folder-'))
  const probe = join(dir, 'probe.cjs')
  // The overlay reads --win from argv when it loads.
  writeFileSync(
    probe,
    `const config = require(${JSON.stringify(join(import.meta.dirname, 'electron-builder.fork.config.cjs'))})
const upstream = require(${JSON.stringify(join(repoRoot, 'config/electron-builder.config.cjs'))})
const index = ${JSON.stringify(builderIndex)}
const { AppInfo } = require(index)
const { getWindowsInstallationDirName } = require(require('node:path').join(index, '../targets/targetUtil.js'))
const { UUID } = require('node:module').createRequire(index)('builder-util-runtime')
const metadata = { name: 'orca', version: '1.4.322001', ...config.extraMetadata }
const appInfo = new AppInfo({ metadata, config }, null, config.win)
const assisted = config.nsis.oneClick === false || config.nsis.perMachine === true
process.stdout.write(JSON.stringify({ include: config.nsis.include, defines: {
  APP_FILENAME: getWindowsInstallationDirName(appInfo, assisted), APP_PACKAGE_NAME: appInfo.name,
  PRODUCT_FILENAME: appInfo.productFilename },
  stockGuid: UUID.v5(upstream.appId, UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')) }))`
  )
  const result = spawnSync(process.execPath, [probe, '--win'], { cwd: repoRoot, encoding: 'utf8' })
  expect(result.status, result.stderr).toBe(0)
  installer = JSON.parse(result.stdout)
  defines = readDefines(installer.include, { ...installer.defines })
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('Windows install folder', () => {
  it('defaults to Programs\\blackfish, on the folder page and silently', () => {
    expect(defines.APP_FILENAME).toBe('blackfish')
    expect(defines.PRODUCT_FILENAME).toBe('Orca')
    // Both read $INSTDIR, which electron-builder sets here for a new install.
    const defaults = template('multiUser.nsh').match(/StrCpy \$INSTDIR "\$0\\.*"/g)
    expect(new Set(defaults)).toEqual(new Set(['StrCpy $INSTDIR "$0\\${APP_FILENAME}"']))
  })

  it('adds a blackfish subfolder to a folder with other files', () => {
    const added = nsis('orca-install-directory.nsh').match(
      /StrCpy \$orcaTargetDir "\$orcaTargetDir\\.*"/g
    )
    expect(new Set(added)).toEqual(
      new Set(['StrCpy $orcaTargetDir "$orcaTargetDir\\${APP_FILENAME}"'])
    )
  })

  it("keeps upstream's hooks that spare stock Orca, found by its own registration", () => {
    expect(defines.FORK_STOCK_ORCA_KEY).toBe(`Software\\${installer.stockGuid}`)
    expect(nsis('orca-install-directory.nsh')).toContain('!insertmacro FORK_CHECK_TARGET_DIR')
    expect(nsis('orca-installer-hooks.nsh')).toMatch(
      /!insertmacro FORK_UNINSTALL_BESIDE_STOCK_ORCA \$2\s+!endif\s+nsExec::Exec 'taskkill/
    )
    expect(nsis('orca-other-install-check.nsh')).toContain(
      '!insertmacro FORK_STOCK_ORCA_STATE ${OUT}'
    )
  })
})
