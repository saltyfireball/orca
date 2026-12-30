// BAD-2264 (FORK.md "A skill with a key in it is not shared by accident"): what a skill bundle holds
// is looked through as it was staged, so what is checked is what is sent.
import { lstat, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  findSkillShareKeys,
  isSkillEnvFileName,
  SKILL_SHARE_HOLDS_KEY_CODE,
  skillShareKeyLines,
  type SkillShareKey
} from '#shared/fork/skill-share-keys'
import { AgentSkillSharingError } from '#shared/skills/sharing/agent-skill-sharing-contract'
import { forkSocketCallerAgent, type GateContext } from '../pairing-person/pairing-person-gate'

export async function forkStagedSkillKeys(
  stagedDirectory: string,
  skill: { name: string; files: readonly { path: string; classification: string }[] }
): Promise<SkillShareKey[]> {
  const found: SkillShareKey[] = []
  for (const { path, classification } of skill.files) {
    if (classification === 'text') {
      const text = await readFile(join(stagedDirectory, ...path.split('/')), 'utf8')
      found.push(...findSkillShareKeys(`${skill.name}/${path}`, text))
    }
  }
  return found
}

/** A copy filter that leaves .env files out; a folder of that name (a Python environment) stays. */
export async function forkCopiesSkillEntry(source: string): Promise<boolean> {
  return !isSkillEnvFileName(basename(source)) || (await lstat(source)).isDirectory()
}

/** The person's choices on `orca skills share`: never an agent's. */
export type SkillSharePersonChoice = { includeEnvFiles?: boolean; keysSeen?: string }

export async function forkRequirePersonForShareChoice(
  choice: SkillSharePersonChoice,
  context: GateContext
): Promise<void> {
  if (!choice.includeEnvFiles && choice.keysSeen === undefined) {
    return
  }
  if (
    context.caller?.kind !== 'local-cli' ||
    context.plugin ||
    (await forkSocketCallerAgent(context))
  ) {
    throw new AgentSkillSharingError(
      SKILL_SHARE_HOLDS_KEY_CODE,
      'Not shared: only a person can share .env files, or a skill that looks like it holds a key, from their own terminal or with Share in the app. Nothing was uploaded.'
    )
  }
}

/** Throws unless there is no key, or a person has seen exactly these lines. */
export function forkAssertShareHoldsNoKey(
  bundled: readonly SkillShareKey[],
  releaseNotes: string,
  keysSeen: string | undefined
): void {
  const keys = [...bundled, ...findSkillShareKeys('release notes', releaseNotes)]
  const lines = skillShareKeyLines(keys)
  if (keys.length === 0 || keysSeen === lines) {
    return
  }
  throw new AgentSkillSharingError(
    SKILL_SHARE_HOLDS_KEY_CODE,
    `Not shared: it looks like it holds a key or password in ${lines}. Nothing was uploaded.`,
    {
      lines,
      nextSteps: [
        'Take the value out of the file, or put a placeholder such as <token> in its place, and run the command again.',
        'Only a person can share it as it is: from a terminal, or with Share in the app.'
      ]
    }
  )
}
