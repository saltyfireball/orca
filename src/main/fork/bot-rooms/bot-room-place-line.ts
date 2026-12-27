// Fork (BAD-1135, FORK.md "Bot rooms from the CLI"): Orca's line naming the room and thread a member's
// turn is in, as `orca bot room read|post` take them, so the member can answer there later. Readers
// take the first line that starts with the prefix: Orca's, which comes before any quoted text.
import { BOT_ORCA_CLI } from '../../bots/turns/bot-orca-cli-command'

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
