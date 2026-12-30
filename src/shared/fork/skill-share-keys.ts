// Keys in a skill about to be shared by link (FORK.md, BAD-2264): which file and line holds one and
// what it looks like, never the value. The patterns are the artifact check's (artifact-secrets.ts).
import { findArtifactSecrets, type ArtifactSecret } from './artifact-secrets'

/** `path` is `<skill>/<file>`. */
export type SkillShareKey = ArtifactSecret & { path: string }

export const SKILL_SHARE_HOLDS_KEY_CODE = 'agent_skill_holds_key'

export function findSkillShareKeys(path: string, text: string): SkillShareKey[] {
  return findArtifactSecrets(text).map((secret) => ({ path, ...secret }))
}

const TEMPLATE_ENDINGS = new Set(['example', 'sample', 'template', 'dist'])

/** `.env` and `.env.local`, not a template such as `.env.example`. */
export function isSkillEnvFileName(name: string): boolean {
  const folded = name.toLowerCase()
  return (
    folded === '.env' ||
    (folded.startsWith('.env.') && !TEMPLATE_ENDINGS.has(folded.split('.').at(-1)!))
  )
}

const LISTED = 10

/** "deploy/run.sh line 3 (GitHub token), deploy/notes.md line 9 (password or token) and 3 more". */
export function skillShareKeyLines(keys: readonly SkillShareKey[]): string {
  const listed = keys
    .slice(0, LISTED)
    .map(({ path, line, kind }) => `${path} line ${line} (${kind})`)
  const more = keys.length - listed.length
  return `${listed.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}
