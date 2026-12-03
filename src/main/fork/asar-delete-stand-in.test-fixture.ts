// BAD-1392: a stand-in for node:fs/promises rm as it behaves inside Electron. Electron's fs patch
// sees a file named *.asar as a folder, so a recursive rm deletes everything else in the tree,
// leaves each archive and its parent folders behind, and fails with ENOTEMPTY.
// asar-delete-stand-in.test.ts pins this against the real Electron binary.
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import type { rm } from 'node:fs/promises'
import { join } from 'node:path'

type Rm = typeof rm

/** Deletes `dir` except its *.asar files; true when the folder is gone. */
function removeAllButArchives(dir: string): boolean {
  let kept = false
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.name.endsWith('.asar')) {
      kept = true
    } else if (entry.isDirectory()) {
      kept = !removeAllButArchives(path) || kept
    } else {
      unlinkSync(path)
    }
  }
  if (!kept) {
    rmdirSync(dir)
  }
  return !kept
}

export function electronPatchedRm(actual: Rm): Rm {
  return async (path, options) => {
    const target = String(path)
    let isFolder = false
    try {
      isFolder = lstatSync(target).isDirectory()
    } catch {
      // Missing: the real rm reports it (or ignores it with force).
    }
    if (!options?.recursive || !isFolder) {
      return actual(path, options)
    }
    if (removeAllButArchives(target)) {
      return
    }
    throw Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${target}'`), {
      code: 'ENOTEMPTY',
      syscall: 'rmdir',
      path: target
    })
  }
}
