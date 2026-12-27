// v1.4.314 merge: upstream test files that sit at their max-lines budget and need one fork default
// set to upstream's behaviour get it here, by file, since they have no room for the lines. The
// module is imported only inside that file's hooks, so no other test loads it.
import { afterEach, beforeEach, expect } from 'vitest'

// BAD-1591: upstream's finished bot chat close cases are not about the fork's grace and idle
// window, so its rule reads a time long past both.
const FINISHED_CHAT_CLOSE_TEST = 'src/main/bots/chats/bot-finished-chat-close.test.ts'

const inFinishedChatCloseTest = (): boolean =>
  (expect.getState().testPath ?? '').replaceAll('\\', '/').endsWith(FINISHED_CHAT_CLOSE_TEST)

const finishedChatClose = () =>
  import('../../../src/main/fork/bot-chat-close/upstream-finished-chat-close')

beforeEach(async () => {
  if (inFinishedChatCloseTest()) {
    const close = await finishedChatClose()
    close.setForkFinishedChatCloseClockForTests(() => Date.parse('2100-01-01T00:00:00Z'))
  }
})

afterEach(async () => {
  if (inFinishedChatCloseTest()) {
    ;(await finishedChatClose()).resetForkFinishedChatCloseForTests()
  }
})
