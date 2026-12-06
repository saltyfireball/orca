// BAD-1508 (FORK.md "Restart a chat's agent"): the files a custom agent's command runs, found from
// the command itself, and whether one of them changed since the agent started. Cheap and bounded:
// the program, any script its arguments name, a `-m` module found from its folder or PYTHONPATH,
// and each one's package folder (the nearest folder with a package manifest), code files only, so
// the agent's own data files never read as a change.
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, extname, isAbsolute, join, parse, resolve } from 'node:path'

export type AgentProgramLaunch = {
  command: string
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string | undefined>>
}

/** Single files (any kind) and folders whose code files count. */
export type AgentProgramPaths = { files: string[]; trees: string[] }

const MANIFESTS = [
  'package.json',
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'Cargo.toml',
  'go.mod',
  'deno.json',
  'Gemfile'
]
const CODE_EXTENSIONS = new Set([
  '.py',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.tsx',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.lua',
  '.php',
  '.pl',
  '.sh',
  '.so',
  '.dylib',
  '.node'
])
const CODE_NAMES = new Set(MANIFESTS)
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__', 'venv', 'site-packages'])
const MAX_FILES = 4000
const MAX_DEPTH = 8
const MANIFEST_LEVELS = 4
const MAX_SCRIPT_ARGS = 8

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() === true
}

async function isFolder(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() === true
}

/** Folders too broad to scan whole: a scan there reads only the files named. */
function tooBroad(folder: string): boolean {
  const home = homedir()
  return (
    folder === parse(folder).root ||
    folder === home ||
    folder === dirname(home) ||
    folder === tmpdir()
  )
}

async function onPath(command: string, env: AgentProgramLaunch['env']): Promise<string | null> {
  const names =
    process.platform === 'win32' && !extname(command)
      ? ['.exe', '.cmd', '.bat', ''].map((ext) => command + ext)
      : [command]
  for (const folder of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      if (await isFile(join(folder, name))) {
        return join(folder, name)
      }
    }
  }
  return null
}

/** The nearest folder up from `file` holding a package manifest, a few levels at most. */
async function packageFolder(file: string): Promise<string | null> {
  let folder = dirname(file)
  for (let level = 0; level < MANIFEST_LEVELS && !tooBroad(folder); level += 1) {
    for (const manifest of MANIFESTS) {
      if (await isFile(join(folder, manifest))) {
        return folder
      }
    }
    const parent = dirname(folder)
    if (parent === folder) {
      break
    }
    folder = parent
  }
  return null
}

/** A program file and its package folder, or its own folder when it has none. */
async function addProgramFile(paths: AgentProgramPaths, file: string, ownFolder: boolean) {
  const real = await realpath(file).catch(() => file)
  paths.files.push(real)
  const folder = (await packageFolder(real)) ?? (ownFolder ? dirname(real) : null)
  if (folder && !tooBroad(folder)) {
    paths.trees.push(folder)
  }
}

async function pythonModule(
  name: string,
  launch: AgentProgramLaunch,
  paths: AgentProgramPaths
): Promise<void> {
  const top = name.split('.')[0]
  if (!top) {
    return
  }
  const roots = [launch.cwd, ...(launch.env.PYTHONPATH ?? '').split(delimiter).filter(Boolean)]
  for (const root of roots.flatMap((entry) => [entry, join(entry, 'src')])) {
    const folder = resolve(launch.cwd, root, top)
    if (await isFolder(folder)) {
      paths.trees.push(folder)
      return
    }
    if (await isFile(`${folder}.py`)) {
      paths.files.push(`${folder}.py`)
      return
    }
  }
}

/** What the launch runs, as far as its command and arguments say. */
export async function agentProgramPaths(launch: AgentProgramLaunch): Promise<AgentProgramPaths> {
  const paths: AgentProgramPaths = { files: [], trees: [] }
  const { command, args, cwd } = launch
  const program =
    isAbsolute(command) || /[\\/]/.test(command)
      ? resolve(cwd, command)
      : await onPath(command, launch.env)
  if (program && (await isFile(program))) {
    await addProgramFile(paths, program, false)
  }
  for (let i = 0; i < args.length && i < MAX_SCRIPT_ARGS; i += 1) {
    const arg = args[i]
    if (arg === '-m' && args[i + 1]) {
      await pythonModule(args[i + 1], launch, paths)
      i += 1
    } else if (!arg.startsWith('-') && (await isFile(resolve(cwd, arg)))) {
      await addProgramFile(paths, resolve(cwd, arg), true)
    }
  }
  return { files: [...new Set(paths.files)], trees: [...new Set(paths.trees)] }
}

function countsInTree(name: string): boolean {
  return CODE_EXTENSIONS.has(extname(name).toLowerCase()) || CODE_NAMES.has(name)
}

/** The first file changed after `sinceMs`, or null. A tree is read at most MAX_FILES deep. */
export async function changedProgramFile(
  paths: AgentProgramPaths,
  sinceMs: number
): Promise<string | null> {
  for (const file of paths.files) {
    if (((await stat(file).catch(() => null))?.mtimeMs ?? 0) > sinceMs) {
      return file
    }
  }
  let budget = MAX_FILES
  const walk = async (folder: string, depth: number): Promise<string | null> => {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
    const subfolders: string[] = []
    for (const entry of entries) {
      if (budget <= 0) {
        return null
      }
      const path = join(folder, entry.name)
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !SKIPPED_FOLDERS.has(entry.name)) {
          subfolders.push(path)
        }
      } else if (entry.isFile() && countsInTree(entry.name)) {
        budget -= 1
        if (((await stat(path).catch(() => null))?.mtimeMs ?? 0) > sinceMs) {
          return path
        }
      }
    }
    if (depth >= MAX_DEPTH) {
      return null
    }
    for (const subfolder of subfolders) {
      const found = await walk(subfolder, depth + 1)
      if (found) {
        return found
      }
    }
    return null
  }
  for (const tree of paths.trees) {
    const found = await walk(tree, 0)
    if (found) {
      return found
    }
  }
  return null
}
