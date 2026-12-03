// BAD-1392: pins the stand-in in asar-delete-stand-in.test-fixture.ts to Electron itself, so the
// tests that use it (worktree reclaim) fail for the reason a real Electron delete fails.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { electronPatchedRm } from './asar-delete-stand-in.test-fixture'

const require = createRequire(import.meta.url)

function electronBinary(): string | null {
  try {
    const path = require('electron') as unknown
    return typeof path === 'string' && existsSync(path) ? path : null
  } catch {
    return null
  }
}

// Runs in Electron as Node: builds dist/{a.txt, sub/b.txt, sub/app.asar (a real archive)}, then
// deletes it with patched fs and, if that fails, with original-fs.
const SCRIPT = `
const fs = require('fs'), ofs = require('original-fs'), path = require('path')
const [root, asarModule] = process.argv.slice(2)
;(async () => {
  const out = path.join(root, 'dist'), src = path.join(root, 'src')
  ofs.mkdirSync(path.join(out, 'sub'), { recursive: true })
  ofs.mkdirSync(src)
  ofs.writeFileSync(path.join(src, 'index.js'), '1')
  ofs.writeFileSync(path.join(out, 'a.txt'), 'x')
  ofs.writeFileSync(path.join(out, 'sub', 'b.txt'), 'y')
  await require(asarModule).createPackage(src, path.join(out, 'sub', 'app.asar'))
  const result = {}
  try { await fs.promises.rm(out, { recursive: true, force: true }); result.patched = 'ok' }
  catch (error) { result.patched = error.code }
  result.left = ofs.existsSync(out) ? ofs.readdirSync(out, { recursive: true }).sort() : null
  await ofs.promises.rm(out, { recursive: true, force: false })
  result.originalGone = !ofs.existsSync(out)
  process.stdout.write(JSON.stringify(result))
  process.exit(0)
})().catch((error) => { console.error(error); process.exit(1) })
`

let root = ''
afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('Electron recursive delete of a tree with an .asar file', () => {
  const binary = electronBinary()

  it.skipIf(!binary)(
    'fails with ENOTEMPTY and leaves the archive in Electron, as the stand-in does',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'asar-stand-in-'))
      const scriptPath = join(root, 'probe.cjs')
      writeFileSync(scriptPath, SCRIPT)
      const real = JSON.parse(
        execFileSync(
          binary as string,
          [scriptPath, join(root, 'electron'), require.resolve('@electron/asar')],
          {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            encoding: 'utf8',
            timeout: 60_000
          }
        )
      ) as { patched: string; left: string[] | null; originalGone: boolean }
      expect(real).toEqual({
        patched: 'ENOTEMPTY',
        left: ['sub', join('sub', 'app.asar')],
        originalGone: true
      })

      const out = join(root, 'stand-in', 'dist')
      mkdirSync(join(out, 'sub'), { recursive: true })
      writeFileSync(join(out, 'a.txt'), 'x')
      writeFileSync(join(out, 'sub', 'b.txt'), 'y')
      writeFileSync(join(out, 'sub', 'app.asar'), 'archive')
      await expect(
        electronPatchedRm(rm)(out, { recursive: true, force: true })
      ).rejects.toMatchObject({ code: 'ENOTEMPTY' })
      expect(readdirSync(out, { recursive: true }).sort()).toEqual(real.left)
    },
    90_000
  )
})
