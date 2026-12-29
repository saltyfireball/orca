// BAD-2126: the skills on this computer an agent can load, by real folder, and the repository each
// one was installed from. Only the skills CLI's lock files say where a skill came from; a skill in no
// lock is matched by its digest alone.
import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, isAbsolute, sep } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import { skillDirectoryMaxDepth } from '../../../shared/skills/discovery/skill-discovery-depth'
import { discoverSkills } from '../../skills/discovery/skill-native-discovery'
import { findSkillFiles } from '../../skills/discovery/skill-root-file-walk'

export type InstalledSkill = {
  folder: string
  /** In a project on this computer, whose files are the project's. */
  inProject: boolean
}

export type InstalledSkillPlaces = {
  /** Projects on this computer. */
  repos: Repo[]
  botHomes: string[]
}

const SKILL_FOLDERS = ['.agents', '.claude'] as const

const realOrNull = (path: string) => realpath(path).catch(() => null)

function within(folder: string, root: string): boolean {
  const path = relative(root, folder)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/** The projects' real folders; one that holds the home folder says nothing about a skill there. */
async function projectRoots(places: InstalledSkillPlaces, home: string): Promise<string[]> {
  const realHome = (await realOrNull(home)) ?? home
  const roots = await Promise.all(places.repos.map((repo) => realOrNull(repo.path)))
  return roots.filter((root): root is string => root !== null && !within(realHome, root))
}

export async function findInstalledSkills(places: InstalledSkillPlaces): Promise<InstalledSkill[]> {
  const home = homedir()
  const found = await discoverSkills({ repos: places.repos, homeDir: home, refresh: true })
  const folders = found.skills
    .filter((skill) => skill.sourceKind !== 'bundled')
    .map((skill) => skill.directoryPath)
  for (const botHome of places.botHomes) {
    for (const root of ['skills', ...SKILL_FOLDERS.map((name) => join(name, 'skills'))]) {
      const files = await findSkillFiles(join(botHome, root), skillDirectoryMaxDepth('repo'))
      folders.push(...files.map(dirname))
    }
  }
  const roots = await projectRoots(places, home)
  const real = new Set(await Promise.all(folders.map(realOrNull)))
  return [...real]
    .filter((folder): folder is string => folder !== null)
    .map((folder) => ({ folder, inProject: roots.some((root) => within(folder, root)) }))
}

/** The skills CLI's folder name for a skill. */
function lockedFolderName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 255)
}

async function lockSources(path: string): Promise<[string, string][]> {
  try {
    const lock = JSON.parse(await readFile(path, 'utf8')) as {
      skills?: Record<
        string,
        { source?: unknown; sourceUrl?: unknown; sourceType?: unknown } | null
      >
    }
    return Object.entries(lock.skills ?? {}).flatMap(([name, entry]): [string, string][] => {
      const source = [entry?.sourceUrl, entry?.source].find((value) => typeof value === 'string')
      const folder = lockedFolderName(name)
      return folder && typeof source === 'string' && entry?.sourceType !== 'local'
        ? [[folder, source]]
        : []
    })
  } catch {
    // No lock, or one that can't be read: it names no source.
    return []
  }
}

/** The skills CLI's lock files, there or not; an `own` one speaks for the whole home folder. */
export function skillLockFiles(
  places: Pick<InstalledSkillPlaces, 'repos' | 'botHomes'>
): { root: string; own: boolean; file: string }[] {
  const home = homedir()
  const state = process.env.XDG_STATE_HOME
  return [
    { root: home, own: true, file: join(home, '.agents', '.skill-lock.json') },
    ...(state ? [{ root: home, own: true, file: join(state, 'skills', '.skill-lock.json') }] : []),
    ...[...places.repos.map((repo) => repo.path), ...places.botHomes].map((root) => ({
      root,
      own: false,
      file: join(root, 'skills-lock.json')
    }))
  ]
}

/** Real skill folder to the source its lock names. */
export async function installedSkillSources(
  places: InstalledSkillPlaces
): Promise<Map<string, string>> {
  const sources = new Map<string, string>()
  for (const { root, own, file } of skillLockFiles(places)) {
    const realRoot = (await realOrNull(root)) ?? root
    for (const [name, source] of await lockSources(file)) {
      for (const folder of SKILL_FOLDERS) {
        // The CLI's own copy is under .agents; .claude holds the skill only when that has none.
        const real = await realOrNull(join(root, folder, 'skills', name))
        if (real) {
          // A project's lock speaks for its own files only, not for a folder a link in it reaches.
          if (own || within(real, realRoot)) {
            sources.set(real, source)
          }
          break
        }
      }
    }
  }
  return sources
}
