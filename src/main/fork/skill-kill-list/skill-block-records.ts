// BAD-2126: what the skill kill list did on this computer, beside the cached list: the skills
// switched off or kept from bots, and the ones the owner chose to keep. Read from disk each time, so
// a process that never loads the list still leaves out what is in force.
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'

export const SKILL_BLOCKS_FILE = 'fork-skill-kill-list.json'

const blockSchema = lazyZodSchema(() =>
  z.object({
    /** The skill's real folder. */
    folder: z.string().min(1),
    /** The name its SKILL.md was given; absent when no file was renamed. */
    offName: z.string().optional(),
    repository: z.string().optional(),
    digest: z.string().nullable(),
    reason: z.string(),
    advisoryUrl: z.string().optional(),
    told: z.boolean(),
    /** Kept in force until then although no list names it: the list it came from was lost. */
    holdUntil: z.string().optional()
  })
)

const stateSchema = lazyZodSchema(() =>
  z.object({
    blocks: z.array(blockSchema),
    kept: z.array(z.object({ folder: z.string(), digest: z.string().nullable() }))
  })
)

export type SkillBlock = z.infer<typeof blockSchema>
export type SkillBlockState = z.infer<typeof stateSchema>

/** Rejects when the file is there but can't be read: writing over it would lose what is in force. */
export async function readSkillBlockState(dataDir: string): Promise<SkillBlockState> {
  let text: string
  try {
    text = await readFile(join(dataDir, SKILL_BLOCKS_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { blocks: [], kept: [] }
    }
    throw error
  }
  return stateSchema.parse(JSON.parse(text))
}

export async function writeSkillBlockState(dataDir: string, state: SkillBlockState): Promise<void> {
  await mkdir(dataDir, { recursive: true })
  await writePluginFileAtomically(
    join(dataDir, SKILL_BLOCKS_FILE),
    `${JSON.stringify(state, null, 2)}\n`
  )
}

/** This process's plugin data folder, getPluginsDataDir's (a test compares them): bot code runs this
 *  at boot, where the build refuses the plugin discovery that function sits in. Null in a process that has no app environment. */
export function skillKillListDataDir(): string | null {
  try {
    return join(getProfileUserDataPath(), 'plugins-data')
  } catch {
    return null
  }
}

/** Skills without the ones the kill list keeps from bots, by real folder. */
export async function forkWithoutBlockedSkills<T extends { folder: string }>(
  skills: T[]
): Promise<T[]> {
  const dataDir = skills.length > 0 ? skillKillListDataDir() : null
  if (!dataDir) {
    return skills
  }
  const { blocks } = await readSkillBlockState(dataDir)
  const blocked = new Set(blocks.map((block) => block.folder))
  return blocked.size > 0 ? skills.filter((skill) => !blocked.has(skill.folder)) : skills
}
