// BAD-2174 (FORK.md "Web pages in a bot's memory"): labels the new lines of a bot's memory/<topic>.md
// at a turn's end, by MEMORY.md's own rule, against the files as the turn started.
import { join } from 'node:path'
import { tagBotMemoryChanges } from '../../../shared/bot-memory-lines'
import type { BotMemoryTopics } from '../../bots/soul-memory/bot-turn-memory-update'
import type { BotHomeFilesystem } from '../../bots/workspaces/bot-home'

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/

/** True when a file was labelled, so what was read of them is out of date. */
export async function forkLabelBotTopics(
  fs: Pick<BotHomeFilesystem, 'replaceText'>,
  folder: string,
  before: { topics: BotMemoryTopics; memory: string | null },
  now: BotMemoryTopics,
  label: () => Promise<string | null>
): Promise<boolean> {
  // A fact moved from another file keeps the label it had there.
  const elsewhere = [before.memory, ...[...before.topics.values()].map(({ text }) => text)].filter(
    (text) => text !== null
  )
  let labelled = false
  for (const [name, { fingerprint, text }] of now) {
    const had = before.topics.get(name)
    // Too long to have been read, now or before: nothing tells its new lines apart.
    if (text === null || had?.text === null || had?.fingerprint === fingerprint) {
      continue
    }
    const head = FRONT_MATTER.exec(text)?.[0] ?? ''
    const tagged =
      head + tagBotMemoryChanges(had?.text ?? '', text.slice(head.length), await label(), elsewhere)
    if (tagged !== text && (await fs.replaceText(join(folder, 'memory', name), text, tagged))) {
      labelled = true
    }
  }
  return labelled
}
