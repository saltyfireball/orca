// BAD-2126 (FORK.md "A skill known to be malicious is refused"): brings the installed skills in line
// with the kill list. A listed skill is switched off by renaming its SKILL.md, unless the file is a
// project's or git tracks it: that one is left as it is and kept from bots. Nothing is deleted, and
// the name comes back when no entry names the skill any more or the owner keeps it.
import { basename } from 'node:path'
import { findKilledSkill, type SkillKillListEntry } from '../../../shared/fork/skill-kill-list'
import type { PluginKillList } from '../../../shared/plugins/catalog/plugin-kill-list'
import {
  observeSkillPackage,
  skillPackageDigest
} from '../../skills/package-archive/skill-package-identity'
import { KILL_LIST_DROP_HOLD_MS } from '../plugin-kill-list/kill-list-drop-hold'
import {
  findInstalledSkills,
  installedSkillSources,
  type InstalledSkill,
  type InstalledSkillPlaces
} from './installed-skills'
import {
  readSkillBlockState,
  writeSkillBlockState,
  type SkillBlock,
  type SkillBlockState
} from './skill-block-records'
import {
  freeOffName,
  isOffName,
  skillFileExists,
  skillFileTracked,
  switchSkillOff,
  switchSkillOn
} from './skill-file-switch'

export type SkillKillListPassInput = {
  dataDir: string
  list: PluginKillList
  /** Whether a list was in force before this one; a lost list's blocks are held, not lifted. */
  hadList: boolean
  places: InstalledSkillPlaces
  now?: number
}

/** The digest installs are checked by; null for a folder no skill package can be made of. */
async function digestOf(folder: string): Promise<string | null> {
  return observeSkillPackage(folder, undefined, undefined, undefined, process.platform, true).then(
    (observed) => skillPackageDigest(observed.files.filter((file) => !isOffName(file.path))),
    () => null
  )
}

/** Gives a switched-off skill its name back; a record whose name can't come back is let go. */
async function lift(block: SkillBlock): Promise<void> {
  if (!block.offName) {
    return
  }
  if (await switchSkillOn(block.folder, block.offName)) {
    console.warn(`[skills] ${block.folder} is switched on again`)
  } else {
    console.warn(
      `[skills] ${block.folder} is not blocked any more, but ${block.offName} could not get its name back: SKILL.md is there, or the file is gone`
    )
  }
}

/** Blocks an entry still names, or that a lost list left; the others are lifted. */
async function liftUnlisted(
  state: SkillBlockState,
  entries: readonly SkillKillListEntry[],
  hadList: boolean,
  now: number
): Promise<SkillBlock[]> {
  const blocks: SkillBlock[] = []
  for (const block of state.blocks) {
    const { holdUntil, ...rest } = block
    const entry = findKilledSkill(entries, block)
    if (entry) {
      blocks.push({ ...rest, reason: entry.reason, advisoryUrl: entry.advisoryUrl })
      continue
    }
    const until =
      holdUntil ?? (hadList ? undefined : new Date(now + KILL_LIST_DROP_HOLD_MS).toISOString())
    if (until && Date.parse(until) > now) {
      blocks.push({ ...rest, holdUntil: until })
      continue
    }
    try {
      await lift(block)
    } catch (error) {
      blocks.push(block)
      console.warn(`[skills] ${block.folder} could not be switched on; it is tried again:`, error)
    }
  }
  return blocks
}

type ListedSkill = InstalledSkill & {
  digest: string | null
  repository?: string
  entry: SkillKillListEntry
}

async function findListedSkills(
  entries: readonly SkillKillListEntry[],
  blocks: readonly SkillBlock[],
  places: InstalledSkillPlaces
): Promise<ListedSkill[]> {
  const installed = await findInstalledSkills(places)
  const sources = entries.some((entry) => entry.repository)
    ? await installedSkillSources(places)
    : new Map<string, string>()
  const byDigest = entries.some((entry) => entry.digest)
  // The skills CLI may copy a skill into other agents' folders; a copy is the same name and content.
  const copies = new Map<string, string>()
  for (const { folder, digest, repository } of blocks) {
    if (digest && repository) {
      copies.set(`${basename(folder)} ${digest}`, repository)
    }
  }
  const candidates: (InstalledSkill & { digest: string | null; repository?: string })[] = []
  for (const skill of installed) {
    const repository = sources.get(skill.folder)
    const listed = findKilledSkill(entries, { repository }) !== null
    const digest = listed || byDigest || copies.size > 0 ? await digestOf(skill.folder) : null
    if (listed && repository && digest) {
      copies.set(`${basename(skill.folder)} ${digest}`, repository)
    }
    candidates.push({ ...skill, digest, repository })
  }
  const found: ListedSkill[] = []
  for (const candidate of candidates) {
    const digest = candidate.digest ?? (copies.size > 0 ? await digestOf(candidate.folder) : null)
    const copied = digest ? copies.get(`${basename(candidate.folder)} ${digest}`) : undefined
    const repository = findKilledSkill(entries, candidate) ? candidate.repository : copied
    const entry = findKilledSkill(entries, { repository, digest })
    if (entry) {
      found.push({ ...candidate, digest, repository, entry })
    }
  }
  return found
}

/**
 * Applies `list`; returns the blocks its owner has not been told of, and whether what bots may load
 * changed. An empty list with nothing in force reads no folder.
 */
export async function runSkillKillListPass(
  input: SkillKillListPassInput
): Promise<{ untold: SkillBlock[]; changed: boolean }> {
  const { dataDir, list, places } = input
  const entries = list.skills ?? []
  const state = await readSkillBlockState(dataDir)
  if (entries.length === 0 && state.blocks.length === 0) {
    return { untold: [], changed: false }
  }
  const before = new Set(state.blocks.map((block) => block.folder))
  let blocks = await liftUnlisted(state, entries, input.hadList, input.now ?? Date.now())
  const save = () => writeSkillBlockState(dataDir, { ...state, blocks })
  await save()
  const listed = entries.length > 0 ? await findListedSkills(entries, blocks, places) : []
  const listedFolders = new Set(listed.map((skill) => skill.folder))
  if (entries.length > 0) {
    // A SKILL.md that is there and not listed is other content now: a fixed version, or a new skill.
    const there = await Promise.all(blocks.map((block) => skillFileExists(block.folder)))
    blocks = blocks.filter(
      (block, index) =>
        block.holdUntil !== undefined ||
        listedFolders.has(block.folder) ||
        (block.offName !== undefined && !there[index])
    )
  }
  for (const skill of listed) {
    const { folder, digest, repository, entry } = skill
    if (state.kept.some((kept) => kept.folder === folder && kept.digest === digest)) {
      blocks = blocks.filter((block) => block.folder !== folder)
      continue
    }
    const previous = blocks.find((block) => block.folder === folder)
    const leaveFile = skill.inProject || (await skillFileTracked(folder))
    const block: SkillBlock = {
      folder,
      digest,
      ...(repository ? { repository } : {}),
      reason: entry.reason,
      ...(entry.advisoryUrl ? { advisoryUrl: entry.advisoryUrl } : {}),
      // Told once while it stays as it was; one that came back, or changed, is news.
      told: previous?.told === true && !previous.offName && previous.digest === digest
    }
    const others = blocks.filter((other) => other.folder !== folder)
    blocks = [...others, block]
    if (leaveFile) {
      continue
    }
    try {
      const offName = await freeOffName(folder)
      // On disk first: a crash after the rename must still know which name to give back.
      blocks = [...others, { ...block, offName }]
      await save()
      await switchSkillOff(folder, offName)
      console.warn(`[skills] the safety list names ${folder}; its SKILL.md is now ${offName}`)
    } catch (error) {
      blocks = [...others, block]
      console.warn(
        `[skills] the safety list names ${folder}, which could not be switched off:`,
        error
      )
    }
  }
  await save()
  const after = new Set(blocks.map((block) => block.folder))
  return {
    untold: blocks.filter((block) => !block.told),
    changed: before.size !== after.size || [...after].some((folder) => !before.has(folder))
  }
}

/** The owner's answer: kept off, or used anyway until its content changes. */
export async function answerSkillBlock(
  dataDir: string,
  folder: string,
  use: boolean
): Promise<void> {
  const state = await readSkillBlockState(dataDir)
  const block = state.blocks.find((entry) => entry.folder === folder)
  if (!block) {
    return
  }
  const others = state.blocks.filter((entry) => entry !== block)
  if (!use) {
    await writeSkillBlockState(dataDir, { ...state, blocks: [...others, { ...block, told: true }] })
    return
  }
  // First: the record says which name to give back until it has been.
  await lift(block)
  const kept = state.kept.filter((entry) => entry.folder !== folder)
  await writeSkillBlockState(dataDir, {
    blocks: others,
    kept: [...kept, { folder, digest: block.digest }]
  })
}
