// BAD-2126: prints the digest that names a skill folder in the kill list's `skills` entries, the one
// Orca's installs check. Run with tsx: tsx config/scripts/fork/skill-digest.ts SKILL_FOLDER
import { observeSkillPackage } from '../../../src/main/skills/package-archive/skill-package-identity'

async function main(): Promise<void> {
  const folder = process.argv[2]
  if (!folder) {
    throw new Error('Usage: skill-digest.ts SKILL_FOLDER')
  }
  process.stdout.write(`${(await observeSkillPackage(folder)).observedDigest}\n`)
}

void main()
