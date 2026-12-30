// @vitest-environment happy-dom
// BAD-1440: an old agy on a paired server is that server's to update, so its notice names it.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from '../../host-access/native-chat-host-setup'
import { NativeChatHostStatusLine } from './NativeChatHostStatusLine'

const NOTICE = AGENT_SESSION_HOST_STATUS_COPY['antigravity-outdated']

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the label reads only id and name.
const pairedServer = [
  { id: 'env_build', name: 'build box' }
] as unknown as AppState['runtimeEnvironments']

function OutdatedNotice({ setup }: { setup: NativeChatHostSetup }): React.JSX.Element {
  return (
    <NativeChatHostSetupContext.Provider value={setup}>
      <NativeChatHostStatusLine presentation="antigravity-outdated" tone="warning" />
    </NativeChatHostSetupContext.Provider>
  )
}

/** The card draws the first sentence as its title, without its full stop. */
const joined = (card: HTMLElement): string => (card.textContent ?? '').replace(/\s+/g, '')
const plain = (notice: string): string => notice.replace(/\. /, '').replace(/\s+/g, '')

function renderNotice(host: RuntimeClientTarget | undefined): string {
  cleanup()
  useAppStore.setState({ runtimeEnvironments: pairedServer })
  const { container } = render(
    <OutdatedNotice setup={{ signIn: null, install: null, update: null, host }} />
  )
  return joined(container)
}

afterEach(() => {
  cleanup()
})

describe('the outdated agy notice', () => {
  it('names the paired server whose agy is old', () => {
    expect(renderNotice({ kind: 'environment', environmentId: 'env_build' })).toBe(
      plain(`On build box: ${NOTICE}`)
    )
  })

  it('says an unnamed server is a server, not this computer', () => {
    expect(renderNotice({ kind: 'environment', environmentId: 'env_unnamed' })).toMatch(
      /^On.+:YourAntigravityCLI/
    )
  })

  it('stays as it was on this computer', () => {
    expect(renderNotice({ kind: 'local' })).toBe(plain(NOTICE))
    expect(renderNotice(undefined)).toBe(plain(NOTICE))
  })
})

// BAD-1481: an old copilot on a paired server is that server's to update too.
function CopilotNotice({ setup }: { setup: NativeChatHostSetup }): React.JSX.Element {
  return (
    <NativeChatHostSetupContext.Provider value={setup}>
      <NativeChatHostStatusLine presentation="copilot-outdated" tone="warning" />
    </NativeChatHostSetupContext.Provider>
  )
}

describe('the outdated copilot notice', () => {
  const COPILOT = AGENT_SESSION_HOST_STATUS_COPY['copilot-outdated']

  function renderCopilot(host: RuntimeClientTarget | undefined): string {
    cleanup()
    useAppStore.setState({ runtimeEnvironments: pairedServer })
    const { container } = render(
      <CopilotNotice setup={{ signIn: null, install: null, update: null, host }} />
    )
    return joined(container)
  }

  it('names the paired server whose copilot is old, and offers no agy update', () => {
    expect(renderCopilot({ kind: 'environment', environmentId: 'env_build' })).toBe(
      plain(`On build box: ${COPILOT}`)
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('stays as it is on this computer', () => {
    expect(renderCopilot({ kind: 'local' })).toBe(plain(COPILOT))
  })
})
