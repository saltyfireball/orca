// BAD-2146 (FORK.md "Skill hooks after a restart"): Claude keeps the hooks a skill declares in its
// SKILL.md in the process that ran the skill. A resumed conversation starts a new process (after the
// idle stop, an app restart or Restart agent) without them, so a command the skill blocked can run.
// The chat says so in one line, until the skill runs again.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { parse } from 'yaml'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { writeStructuredAgentSessionOrcaNote } from '../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { joinClaudeProjectsPath } from '../../native-chat/transcript-discovery/session-file-resolver-claude-probe'

const SKILL_FOLDER = 'Base directory for this skill: '
const MAX_NAME = 80

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The folder a transcript line says a skill was loaded from into the main conversation. A forked
 *  skill's hooks end with its own subagent, and its lines are in that subagent's file. */
function skillRunOf(line: string): { folder: string; uuid: string } | null {
  if (!line.includes(SKILL_FOLDER)) {
    return null
  }
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(entry) || entry.type !== 'user' || !entry.isMeta || entry.isSidechain) {
    return null
  }
  const content = isRecord(entry.message) ? entry.message.content : null
  const text = Array.isArray(content)
    ? content
        .map((part) => (isRecord(part) ? part.text : null))
        .find((each) => typeof each === 'string')
    : content
  if (typeof text !== 'string' || !text.startsWith(SKILL_FOLDER)) {
    return null
  }
  const folder = text.slice(SKILL_FOLDER.length).split('\n', 1)[0]!.trim()
  return folder ? { folder, uuid: String(entry.uuid) } : null
}

/** Each skill folder the conversation ran, with its last run. */
async function skillRuns(transcript: string): Promise<Map<string, string>> {
  const runs = new Map<string, string>()
  const lines = createInterface({
    input: createReadStream(transcript, 'utf8'),
    crlfDelay: Infinity
  })
  for await (const line of lines) {
    const run = skillRunOf(line)
    if (run) {
      runs.set(run.folder, run.uuid)
    }
  }
  return runs
}

/** The name of the skill in `folder` when it declares hooks now, else null. */
async function skillWithHooks(folder: string): Promise<string | null> {
  try {
    const front = extractFrontMatter(await readFile(join(folder, 'SKILL.md'), 'utf8'))
    const fields: unknown = front && parse(front.raw.replace(/^\uFEFF?---[^\n]*\n|\n---\s*$/g, ''))
    if (!isRecord(fields) || !isRecord(fields.hooks) || Object.keys(fields.hooks).length === 0) {
      return null
    }
    const name = typeof fields.name === 'string' ? fields.name.trim() : ''
    return (name || basename(folder)).slice(0, MAX_NAME)
  } catch {
    // Gone or unreadable: nothing says it had hooks.
    return null
  }
}

/** The line a resumed conversation owes, or null when no skill it ran declares hooks. */
export async function forkSkillHooksOffLine(
  transcript: string
): Promise<{ id: string; text: string } | null> {
  const names: string[] = []
  const id = createHash('sha256')
  for (const [folder, uuid] of await skillRuns(transcript)) {
    const name = await skillWithHooks(folder)
    if (name) {
      names.push(name)
      id.update(`${folder}\n${uuid}\n`)
    }
  }
  if (names.length === 0) {
    return null
  }
  const one = names.length === 1
  return {
    // One line per run of the skills: a chat that sleeps and wakes again does not repeat it.
    id: `fork-skill-hooks-off:${id.digest('hex').slice(0, 32)}`,
    text: `The agent was started again, so the hooks of the ${one ? 'skill' : 'skills'} ${names.join(', ')} are off: what they block or check is not blocked or checked now. Run the ${one ? 'skill' : 'skills'} again to turn them back on.`
  }
}

/** A new Claude process resumed `providerSessionId`: writes the line if one is owed. */
export async function forkNoteSkillHooksOff(
  sessionId: string,
  providerSessionId: string,
  launch: { claudeConfigDir: string; cwd?: string }
): Promise<void> {
  const transcript = await resolveSessionFilePath('claude', providerSessionId, {
    claudeProjectsDir: joinClaudeProjectsPath(launch.claudeConfigDir, 'projects'),
    cwd: launch.cwd
  })
  const line = transcript && (await forkSkillHooksOffLine(transcript))
  const host = getStructuredAgentSessionHost()
  if (line && host) {
    await writeStructuredAgentSessionOrcaNote(host, sessionId, line.id, {
      kind: 'status',
      tone: 'warning',
      text: line.text
    })
  }
}
