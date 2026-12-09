// Fork hooks for automation-bot-create.ts (rooms, BAD-1092, FORK.md). That upstream file sits at
// max-lines, so its room `--runs-in` is one line where upstream refuses the flag (BAD-1640), and
// two of its own imports come through here with the room lookup.
import type { AutomationBotTarget } from '../../shared/automations/automation-definition'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_ROOM_RUNS_IN_PREFIX } from './bot-room-lookup'

export { forkRoomRunsInChat } from './bot-room-lookup'
export { callerChat } from '../automations/automation-caller-chat'
export type { AutomationOnce } from '../../shared/automation-once'

/** `room:<roomId>[:<threadId>]` runs in a chat: the bot's member session there, looked up once
 *  the bot is known. Any other value upstream did not take is refused, naming rooms too. */
export function forkRoomRunsIn(raw: string): Pick<AutomationBotTarget, 'runsIn'> {
  if (raw.startsWith(BOT_ROOM_RUNS_IN_PREFIX)) {
    return { runsIn: 'chat' }
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--runs-in must be new, chat, chat:<id> or room:<roomId>[:<threadId>]'
  )
}
