// BAD-1856: the phone's approval card draws hidden characters as marks with a warning and says how much a
// cut command leaves out; Allow sends only the option id.
// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { mobileNativeChatApprovalSay } from '../../session/native-chat/input/prompts/mobile-native-chat-approval-say'
import {
  projectStructuredPermission,
  type StructuredApprovalItem
} from '../../session/native-chat/input/prompts/mobile-structured-agent-prompts'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('react-native-reanimated', async () =>
  Object.assign(
    (await import('../../fork/phone-compat/phone-compat-expo')).phoneCompatReanimated(),
    { View: 'div' }
  )
)
vi.mock('expo-modules-core', async () =>
  (await import('../../fork/phone-compat/phone-compat-expo')).phoneCompatExpo()
)
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn() } }))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return { AlertTriangle: Icon, ArrowUp: Icon, Check: Icon, ChevronDown: Icon, Ellipsis: Icon }
})
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: ({ content }: { content: string }) => content
}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerSelection: () => {},
  triggerStart: () => {},
  triggerMediumImpact: () => {}
}))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({
  PullDownMenu: ({
    visible,
    groups
  }: {
    visible: boolean
    groups: readonly (readonly { id?: string; label: string; onPress: () => void }[])[]
  }) =>
    visible ? (
      <div role="menu">
        {groups.flat().map((item) => (
          <button key={item.id ?? item.label} type="button" role="menuitem" onClick={item.onPress}>
            {item.label}
          </button>
        ))}
      </div>
    ) : null
}))

import { MobileNativeChatPermission } from '../../session/native-chat/input/prompts/MobileNativeChatPermission'

const options = [
  { id: 'allow', label: 'Allow', intent: 'allow_once' as const },
  { id: 'deny', label: 'Deny', intent: 'reject_once' as const }
]

function project(command: string, forkCut?: number) {
  const item: StructuredApprovalItem = {
    itemId: 'item-1',
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: {
      kind: 'approval',
      title: 'Allow Bash?',
      toolName: 'Bash',
      description: 'Run it',
      detail: JSON.stringify({ command }),
      options,
      declineFeedback: true,
      ...(forkCut ? { forkCut } : {}),
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
  return projectStructuredPermission(item, mobileNativeChatApprovalSay(translate), {
    agent: 'claude',
    appendComposerText: true,
    hostSupport: { promptCancel: true }
  })!
}

describe('phone approval card hidden characters', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('marks an override, a zero-width character and an escape, warns, and Allow sends the option id', async () => {
    const permission = project('cat a\u202Etxt.sh\u200B; echo \u001b[8mx')
    const detail = permission.detail
    const sent: string[] = []
    act(() =>
      root.render(
        <MobileNativeChatPermission
          permission={permission}
          onRespond={async (s) => (sent.push(s), true)}
        />
      )
    )
    const text = container.textContent ?? ''
    expect(text).toContain('cat a[U+202E]txt.sh[U+200B]; echo [U+001B][8mx')
    // oxlint-disable-next-line no-control-regex -- the escape is what must not reach the card
    expect(text).not.toMatch(/[\u202E\u200B\u001b]/)
    expect(
      container.querySelector('[data-testid="fork-approval-hidden-characters"]')?.textContent
    ).toContain('3 hidden or direction-changing')
    const allow = [...container.querySelectorAll<HTMLElement>('[role="button"]')].find(
      (el) => el.textContent?.trim() === 'Allow'
    )!
    act(() => allow.click())
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('allow')
    expect(permission.detail).toBe(detail)
  })

  it('leaves right-to-left text as written with no warning', () => {
    const command = 'echo "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD"'
    act(() =>
      root.render(
        <MobileNativeChatPermission permission={project(command)} onRespond={async () => true} />
      )
    )
    expect(container.textContent).toContain(command)
    expect(container.querySelector('[data-testid="fork-approval-hidden-characters"]')).toBeNull()
  })

  it('says how much a cut command leaves out on Show all', () => {
    const command = Array.from({ length: 12 }, (_, line) => `echo line ${line}`).join('\n')
    act(() =>
      root.render(
        <MobileNativeChatPermission permission={project(command)} onRespond={async () => true} />
      )
    )
    expect(container.querySelector('[data-testid="approval-command-toggle"]')?.textContent).toMatch(
      /^Show all \(\d+ more characters\)$/
    )
  })

  // BAD-2241
  it('shows the end of a 6,000 character command, and says how many characters a card does not hold', () => {
    const command = `echo ${'x'.repeat(5975)} && echo the-very-end`
    const draw = (forkCut?: number): void =>
      act(() =>
        root.render(
          <MobileNativeChatPermission
            key={forkCut}
            permission={project(command, forkCut)}
            onRespond={async () => true}
          />
        )
      )
    const toggle = () =>
      container.querySelector<HTMLElement>('[data-testid="approval-command-toggle"]')!
    draw()
    act(() => toggle().click())
    expect(container.textContent).toContain('the-very-end')
    expect(container.querySelector('[data-testid="fork-approval-missing"]')).toBeNull()
    draw(4321)
    expect(container.querySelector('[data-testid="fork-approval-missing"]')?.textContent).toContain(
      '4321 characters'
    )
    expect(toggle().textContent).toBe('Show more')
  })
})
