// BAD-1440: the phone's outdated agy notice says why and names the host whose agy is old.
import { describe, expect, it } from 'vitest'
import { translate } from '../../../../i18n/mobile-i18n'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { antigravityOutdatedOnHostText, nativeChatHostStatusCopy } from './native-chat-notice-copy'

describe('the outdated agy notice on the phone', () => {
  const notice = nativeChatHostStatusCopy(translate)['antigravity-outdated']

  it("says the desktop's words: older than 1.5.24 can touch protected files without asking", () => {
    expect(notice).toBe(AGENT_SESSION_HOST_STATUS_COPY['antigravity-outdated'])
  })

  it('names the host when the phone knows it', () => {
    expect(antigravityOutdatedOnHostText(notice, 'build box', translate)).toBe(
      `On build box: ${notice}`
    )
    expect(antigravityOutdatedOnHostText(notice, null, translate)).toBe(notice)
  })
})

// BAD-1481: the same for copilot older than 1.0.121.
describe('the outdated copilot notice on the phone', () => {
  it("says the desktop's words: older than 1.0.121, the three approval gaps and the update step", () => {
    expect(nativeChatHostStatusCopy(translate)['copilot-outdated']).toBe(
      AGENT_SESSION_HOST_STATUS_COPY['copilot-outdated']
    )
  })
})
