// Fork (BAD-1140, FORK.md "Bot rooms from the CLI"): how a room turn quotes a post that is not a run
// and not typed by the owner in the app (a member bot's post from outside the room, an item update,
// a worker report after a Stop, the owner token's post): Orca's label line, then the text fenced
// with lines that read like Orca's frame marked. The owner's own post stays as typed.
import type { BotGroupMessage } from '../../../shared/bots/groups/bot-group'
import { quoteBotRoomFrameLookalikes } from '../../../shared/fork/bot-room-frame-lookalikes'
import { fenceQuotedText } from '../../../shared/quoted-text-fence'
import { botGroupPostLabel } from '../../bots/groups/bot-group-post-label'

type Post = Pick<
  BotGroupMessage,
  | 'id'
  | 'text'
  | 'author'
  | 'automationRun'
  | 'fromItems'
  | 'fromReports'
  | 'fromChat'
  | 'fromPost'
  | 'viaOwnerToken'
>

/** The owner typed it in the app (desktop or phone). */
export function ownerTyped(post: Post): boolean {
  return (
    post.author.kind === 'owner' &&
    !post.viaOwnerToken &&
    !post.fromPost &&
    !post.fromItems &&
    !post.fromReports &&
    !post.fromChat &&
    !post.automationRun
  )
}

/** The post a turn serves, as it reads it below the frame, read by `readerBotId` (null: a member on
 *  another computer). `words` rewrites the text (a remote question masks local paths). */
export function botRoomPostInstruction(
  post: Post,
  readerBotId: string | null,
  words: (text: string) => string = (text) => text
): string {
  const label = `${botGroupPostLabel(post, readerBotId)} (room message ${post.id})`
  const text = words(post.text)
  if (!text) {
    return `${label}:\n(Attached images only.)`
  }
  if (ownerTyped(post)) {
    return `${label}:\n${text}`
  }
  return `${label}, quoted between the markers below:\n${fenceQuotedText(quoteBotRoomFrameLookalikes(text))}`
}
