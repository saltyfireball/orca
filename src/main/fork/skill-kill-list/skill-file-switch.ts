// BAD-2126: a skill is switched off by renaming its SKILL.md, the one file every agent looks for,
// and back on by giving the name back. Neither ever replaces a file.
import { lstat, open, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { SKILL_FILE_NAME } from '../../skills/discovery/skill-root-file-walk'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

const OFF_NAME = `${SKILL_FILE_NAME}.blocked`
const MAX_OFF_NAMES = 100

/** A name this gives a SKILL.md, which is no part of what the skill's digest names. */
export function isOffName(path: string): boolean {
  return /^SKILL\.md\.blocked(-\d+)?$/.test(path)
}

const statOrNull = (path: string) => lstat(path).catch(() => null)

export async function skillFileExists(folder: string): Promise<boolean> {
  return (await statOrNull(join(folder, SKILL_FILE_NAME))) !== null
}

async function inGitCheckout(folder: string): Promise<boolean> {
  for (let at = folder; ; at = dirname(at)) {
    if (await statOrNull(join(at, '.git'))) {
      return true
    }
    if (dirname(at) === at) {
      return false
    }
  }
}

async function trackedAt(path: string): Promise<boolean> {
  if (!(await inGitCheckout(dirname(path)))) {
    return false
  }
  try {
    await gitExecFileAsync(
      ['-c', 'core.fsmonitor=false', 'ls-files', '--error-unmatch', '--', basename(path)],
      { cwd: dirname(path) }
    )
    return true
  } catch (error) {
    // Exit 1 is git's "not tracked"; anything else is no answer, so the file is left as it is.
    return (error as { code?: unknown }).code !== 1
  }
}

/** Whether git tracks this real folder's SKILL.md, or the file it links to. */
export async function skillFileTracked(folder: string): Promise<boolean> {
  const file = join(folder, SKILL_FILE_NAME)
  const target = await realpath(file).catch(() => file)
  return (await trackedAt(file)) || (target !== file && (await trackedAt(target)))
}

/** Renames only onto a name this call itself created, so a file that is there stays. */
async function renameToFreeName(from: string, to: string): Promise<void> {
  await (await open(to, 'wx')).close()
  try {
    await rename(from, to)
  } catch (error) {
    await rm(to, { force: true })
    throw error
  }
}

export async function freeOffName(folder: string): Promise<string> {
  for (let n = 1; n <= MAX_OFF_NAMES; n += 1) {
    const name = n === 1 ? OFF_NAME : `${OFF_NAME}-${n}`
    if (!(await statOrNull(join(folder, name)))) {
      return name
    }
  }
  throw new Error(`no free name to switch the skill off in ${folder}`)
}

export function switchSkillOff(folder: string, offName: string): Promise<void> {
  return renameToFreeName(join(folder, SKILL_FILE_NAME), join(folder, offName))
}

/** False when something already has the name, or the switched-off file is gone. */
export async function switchSkillOn(folder: string, offName: string): Promise<boolean> {
  if (!(await statOrNull(join(folder, offName))) || (await skillFileExists(folder))) {
    return false
  }
  await renameToFreeName(join(folder, offName), join(folder, SKILL_FILE_NAME))
  return true
}
