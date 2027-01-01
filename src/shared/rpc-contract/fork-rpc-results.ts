import type { ForkBotChatCloseResult } from '../fork/bot-chat-hide'
import type { ForkBotChatOlderResult } from '../fork/bot-chat-list-filter'
import type { ForkBotRoomColorResult } from '../fork/bot-rooms'
import type { ForkBrowserChatWordReply } from '../fork/browser-chat-word'
import type {
  ForkProjectWorkersLeft,
  ForkProjectWorkersStopped
} from '../fork/project-workers-left'
import type { ForkSettingsUpdateResult } from '../fork/settings-wire'

/** The fork's methods called with upstream's typed `callBotRpc` or the CLI's typed `client.call`. */
export type ForkRpcResults = {
  'bots.items.owner.step': { eventId: string | null; completed: boolean; answered: boolean }
  'fork.botChat.close': ForkBotChatCloseResult
  'fork.botChat.older': ForkBotChatOlderResult
  'fork.projectWorkersLeft.read': ForkProjectWorkersLeft
  'fork.projectWorkersLeft.stop': ForkProjectWorkersStopped
  'fork.botRooms.color': ForkBotRoomColorResult
  'fork.browserTabs.caller': ForkBrowserChatWordReply
  'fork.settings.update': ForkSettingsUpdateResult
}
