// Fork (BAD-1135, FORK.md "Bot rooms from the CLI"): Orca's line naming the room and thread a member's
// turn is in, as `orca bot room read|post` take them, so the member can answer there later. Readers
// take the first line that starts with the prefix: Orca's, which comes before any quoted post.
import { BOT_ORCA_CLI } from '../../bots/bot-preamble'

export const BOT_ROOM_PLACE_PREFIX = 'Room id:'

export type BotRoomPlace = { groupId: string; threadId?: string | undefined }

export function botRoomPlaceLine({ groupId, threadId }: BotRoomPlace, remote = false): string {
  const ids = `${BOT_ROOM_PLACE_PREFIX} ${groupId}; thread id: ${threadId ?? "none (the room's main thread)"}.`
  if (remote) {
    return `${ids} These are the ids \`orca bot room read|post\` takes on the computer the group lives on.`
  }
  const command = `${BOT_ORCA_CLI} bot room read|post ${groupId}${threadId ? ` --thread ${threadId}` : ''}`
  return `${ids} Use them with \`${command}\` to answer here later.`
}

const FORGED = /^(\s*)(room id:)/gim

/** An automation run's own turn sends its text ahead of Orca's line: the saved prompt (its maker's,
 *  kept as is, since the run row reads it by length) and then what the event carried, which cannot
 *  start a line with the prefix, so the first such line stays Orca's. */
export function quoteBotRoomPlaceLookalikes(text: string, keepHead: number): string {
  return `${text.slice(0, keepHead)}${text.slice(keepHead).replace(FORGED, '$1(quoted) $2')}`
}
