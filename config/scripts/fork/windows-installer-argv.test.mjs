// BAD-2036: StdUtils 1.14 frees msvcrt's argv when it unloads, so an NSIS installer or uninstaller
// that reads its arguments through StdUtils.GetParameter/TestParameter dies at exit with 0xC0000374
// where the heap terminates on corruption, after the old uninstaller already removed the app. The
// app-builder-lib patch reads them with CommandLineToArgvW instead, and counts an old uninstaller
// that crashed that way after its exe is gone as finished.
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const requireFromRoot = createRequire(join(process.cwd(), 'package.json'))
const requireFromBuilder = createRequire(requireFromRoot.resolve('electron-builder'))
const generatorPath = requireFromBuilder.resolve(
  'app-builder-lib/out/targets/nsis/nsisScriptGenerator.js'
)
const nsisOut = dirname(generatorPath)
const templatesDir = join(nsisOut, '../../../templates/nsis')
const ARGV_PARSING = /\$\{StdUtils\.(?:Get|Test)Parameter\}|StdUtils::(?:Get|Test)Parameter\b/

function nsisScripts() {
  const scripts = {}
  for (const file of readdirSync(templatesDir, { recursive: true })) {
    if (!/\.(?:nsh|nsi)$/.test(file) || basename(file) === 'StdUtils.nsh') {
      continue
    }
    scripts[file] = readFileSync(join(templatesDir, file), 'utf8')
  }
  return scripts
}

describe('Windows installer argument parsing', () => {
  it('generates flag macros and templates without StdUtils argv parsing', () => {
    const { NsisScriptGenerator } = requireFromBuilder(generatorPath)
    const generator = new NsisScriptGenerator()
    generator.flags(['updated', 'currentuser'])
    const generated = generator.build()
    expect(generated).toContain('!insertmacro TestCommandLineParameter $R9 "updated"')

    const scripts = { 'generated flags': generated, ...nsisScripts() }
    expect(Object.keys(scripts).length).toBeGreaterThan(10)
    expect(Object.keys(scripts).filter((name) => ARGV_PARSING.test(scripts[name]))).toEqual([])
    expect(scripts['include/installer.nsh']).toContain(
      '!insertmacro GetCommandLineParameter $packageFile "package-file" ""'
    )
  })

  it('includes the CommandLineToArgvW macros in every installer and uninstaller header', () => {
    const target = readFileSync(join(nsisOut, 'NsisTarget.js'), 'utf8')
    expect(target).toMatch(
      /include\(path\.join\(nsisUtil_1\.nsisTemplatesDir, "include", "commandLineParameter\.nsh"\)\);\s+const includeDir/
    )
    const macros = readFileSync(join(templatesDir, 'include/commandLineParameter.nsh'), 'utf8')
    expect(macros).toContain("System::Call 'shell32::CommandLineToArgvW(p r0, *i .r1) p .r0'")
    expect(macros).toContain("System::Call 'kernel32::LocalFree(p r0)'")
  })

  it('counts an old uninstaller that crashed with 0xC0000374 as done only once its exe is gone', () => {
    const installUtil = readFileSync(join(templatesDir, 'include/installUtil.nsh'), 'utf8')
    const loop = installUtil.slice(
      installUtil.indexOf('  CheckResult:'),
      installUtil.indexOf('Goto UninstallLoop')
    )
    expect(loop).toContain(
      [
        '      ${if} $R0 == -1073740940',
        '      ${andIfNot} ${FileExists} "$installationDir\\${APP_EXECUTABLE_FILENAME}"',
        '        DetailPrint `Old uninstaller crashed at exit after removing the app: $R0.`',
        '        StrCpy $R0 0',
        '        Return',
        '      ${endIf}'
      ].join('\n')
    )
    expect(loop.match(/StrCpy \$R0 0/g)).toHaveLength(1)
  })
})
