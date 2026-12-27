// BAD-1096 (FORK.md "Bot profile from the CLI"): writes a bot's purpose, the description paragraph
// of its SOUL.md, and nothing else in the file. It runs as one step on the bot's memory queue (the
// one Settings, Forget and turn ends use), so it never interleaves with another home write, and a
// guarded replace means an edit made meanwhile is never overwritten.
import { join } from 'node:path'
import { withSoulPurpose } from '../../../shared/fork/bot-soul-purpose'
import { soulDescription } from '../../../shared/bot-soul'
import type { Bot } from '../../../shared/bot-types'
import type { BotHomeFilesystem } from '../../bots/workspaces/bot-home'
import type { BotMemoryRecord } from '../../bots/soul-memory/bot-memory-record'

const REWRITE_ATTEMPTS = 3

/** Whether SOUL.md changed; throws when it is missing or kept changing. */
export async function writeBotPurpose(
  deps: {
    memory: Pick<BotMemoryRecord, 'after'>
    filesystem: Pick<BotHomeFilesystem, 'readText' | 'replaceText'>
  },
  bot: Pick<Bot, 'id' | 'name'>,
  folder: string,
  purpose: string
): Promise<boolean> {
  const path = join(folder, 'SOUL.md')
  let changed = false
  // Undefined: the MEMORY.md record stays as it is.
  await deps.memory.after(bot.id, async () => {
    for (let attempt = 0; attempt < REWRITE_ATTEMPTS; attempt += 1) {
      const current = await deps.filesystem.readText(path)
      if (current === null) {
        throw new Error(`${bot.name} has no SOUL.md on this computer to write a purpose into.`)
      }
      const next = withSoulPurpose(current, purpose)
      if (next === current) {
        return undefined
      }
      if (await deps.filesystem.replaceText(path, current, next)) {
        changed = true
        console.info('[bots] purpose changed in SOUL.md', {
          botId: bot.id,
          from: soulDescription(current)?.length ?? 0,
          to: purpose.length
        })
        return undefined
      }
    }
    throw new Error('SOUL.md kept changing; try again.')
  })
  return changed
}
