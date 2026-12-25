// BAD-2106 (FORK.md "Program Resume (OSC 7577)"): what a remembered yes says about the file that would
// run, so a script changed since asks again. The file is found as the pane's shell finds it, symlinks
// followed, and hashed; a native binary outside every workspace is only noted as one.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { isProgramResumeRefusedExecutable } from './program-resume-command'
import { isProgramResumeRunner } from './program-resume-runners'

const NATIVE = 'native'
export const PROGRAM_RESUME_CONTENT_PATTERN = /^(?:native|sha256:[0-9a-f]{64})$/

/** ELF, and Mach-O thin (both byte orders, 32 and 64 bit) and fat. */
const NATIVE_MAGIC = new Set([
  '7f454c46',
  'feedface',
  'feedfacf',
  'cefaedfe',
  'cffaedfe',
  'cafebabe',
  'cafebabf'
])

export type ProgramResumeContentHost = {
  /** The PATH the pane's shell looks a bare name up in. */
  searchPath: () => Promise<string>
  workspaceRoots: () => readonly string[]
}

async function runnable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function findProgram(
  executable: string,
  cwd: string | null,
  searchPath: () => Promise<string>
): Promise<string | null> {
  const folders = executable.includes('/') ? [''] : (await searchPath()).split(':')
  for (const folder of folders) {
    const path = folder ? `${folder}/${executable}` : executable
    if (!isAbsolute(path) && cwd === null) {
      return null // Relative to a folder only the shell knows.
    }
    const candidate = resolve(cwd ?? '/', path)
    if (await runnable(candidate)) {
      return candidate
    }
  }
  return null
}

async function insideWorkspace(paths: string[], roots: readonly string[]): Promise<boolean> {
  const real = await Promise.all(roots.map((root) => realpath(root).catch(() => root)))
  return [...roots, ...real].some((root) => paths.some((path) => isPathInsideOrEqual(root, path)))
}

async function isNative(file: FileHandle): Promise<boolean> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(4), 0, 4, 0)
  return NATIVE_MAGIC.has(buffer.subarray(0, bytesRead).toString('hex'))
}

/** Null when the file cannot be found or read, or when it is a program that runs other files (by the
 *  name announced or the file a symlink leads to, BAD-2125): such a yes is never remembered. */
export async function programResumeContent(
  executable: string,
  cwd: string | null,
  host: ProgramResumeContentHost
): Promise<string | null> {
  let file: FileHandle | null = null
  try {
    const path = await findProgram(executable, cwd, host.searchPath)
    if (path === null) {
      return null
    }
    const real = await realpath(path)
    if (
      [executable, real].some((name) => isProgramResumeRunner(name)) ||
      isProgramResumeRefusedExecutable(real)
    ) {
      return null
    }
    file = await open(real, 'r')
    if ((await isNative(file)) && !(await insideWorkspace([path, real], host.workspaceRoots()))) {
      return NATIVE
    }
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) {
      hash.update(chunk)
    }
    return `sha256:${hash.digest('hex')}`
  } catch {
    return null
  } finally {
    await file?.close().catch(() => undefined)
  }
}
