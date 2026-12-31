// @vitest-environment happy-dom
// BAD-1471 (FORK.md "Where work happens"), the phone: through the real chat Markdown under the chat's
// real message provider, the real Items row, the real chat rows and the real Agents list rows.
import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '../../../../src/shared/agent-session/journal/agent-session-message-source'
import type {
  BotChatTreeChat,
  BotChatTreeWorker
} from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { makeTestBotItem } from '../../../../src/shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemWorkerState } from '../../../../src/shared/bots/items/bot-items'

vi.mock('react-native', () => vi.importActual('react-native-web'))
// The setup file's SVG stand-ins, plus the shapes the state glyphs and avatars draw.
vi.mock('react-native-svg', () =>
  Object.fromEntries(
    [
      'Svg',
      'Circle',
      'ClipPath',
      'Defs',
      'Ellipse',
      'G',
      'Line',
      'LinearGradient',
      'Mask',
      'Path',
      'Polygon',
      'Polyline',
      'RadialGradient',
      'Rect',
      'Stop',
      'Text',
      'TSpan',
      'Use',
      'Image'
    ]
      .map((name) => [name, name])
      .concat([['default', 'Svg']])
  )
)
vi.mock('react-native-reanimated', async () =>
  (await import('../../fork/phone-compat/phone-compat-expo')).phoneCompatReanimated()
)
vi.mock('expo-modules-core', async () =>
  (await import('../../fork/phone-compat/phone-compat-expo')).phoneCompatExpo()
)
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
// Block renderers this test draws none of, which reach native-only modules.
vi.mock('../../components/markdown/blocks/MobileMarkdownImageCarousel', () => ({
  renderMobileMarkdownCarouselCode: () => null
}))
vi.mock('../../components/markdown/blocks/mobile-markdown-image-paragraph', () => ({
  renderImageParagraph: () => null
}))
vi.mock('../../components/markdown/blocks/MobileMarkdownRemoteImage', () => ({
  MobileMarkdownRemoteImage: () => null
}))
vi.mock('../../components/markdown/blocks/MobileMarkdownBotCard', () => ({
  MobileMarkdownBotCard: () => null
}))
vi.mock('../../components/markdown/blocks/MobileMarkdownCodeBlock', () => ({
  MobileMarkdownCodeBlock: () => null
}))
vi.mock('../../components/markdown/blocks/MobileMarkdownDetails', () => ({
  MobileMarkdownDetails: () => null
}))
vi.mock('../../components/markdown/blocks/MobileMarkdownCallout', () => ({
  MobileMarkdownCallout: () => null
}))
vi.mock('../../components/markdown/math/MobileMarkdownMath', () => ({
  MobileMarkdownMath: () => null
}))
vi.mock('../../components/mermaid/MermaidDiagram', () => ({ MermaidDiagram: () => null }))
// Row motion is native, as MobileBotChatRows.test.tsx stubs it.
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
// The swipe gesture is native; the row it wraps draws as it does inside it.
vi.mock('../../components/list/SwipeRowActions', () => ({
  SwipeRowActions: ({
    children
  }: {
    children: (guard: (press: () => void) => () => void) => unknown
  }) => children((press) => press)
}))
vi.mock('react-native-gesture-handler', async () => ({
  Gesture: (await import('../phone-compat/phone-compat-native')).chainable(),
  GestureDetector: 'GestureDetector'
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({
  useReducedMotionEnabled: () => true,
  useReduceMotion: () => true
}))

import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { MobileAgentMessageProvider } from '../../session/native-chat/transcript/agent-messages/MobileAgentMessageProvider'
import { MobileBotItemRow } from '../../bots/items/MobileBotItemRow'
import { hostBotChatItems } from '../../bots/host-bot-chat-items'
import { MobileBotChatRow } from '../../bots/chat-tree/MobileBotChatRows'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { hostAgents, type AgentListInput } from '../../agents/agent-list-rows'
import { MobileAgentListRows } from '../../agents/MobileAgentListRows'
import type { HomeAgentEntry } from '../../worktree/catalog/home-worktree-info'

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

function draw(element: ReactElement): ReactTestInstance {
  act(() => {
    tree = create(element)
  })
  return tree!.root
}

/** Every string a subtree draws, joined. */
function textOf(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('')
}

it("opens the worker and the chat a phone chat's words name, linked or bare, as the chat's senders open", () => {
  const opened: AgentMessageSource['senders'][number][] = []
  const markdown = createElement(MobileMarkdown, {
    content:
      'The build runs in [the build worker](dispatch:ctx_0a1b2c3d). ' +
      'Its reviewer is ctx_9f8e7d6c, and it went to `orca_session_id:chat-4242`. ' +
      'A plain [site](https://example.com) stays a web link.'
  })
  const open = (_from: AgentMessageSource, sender: AgentMessageSource['senders'][number]) => {
    opened.push(sender)
  }
  const root = draw(
    <MobileAgentMessageProvider tabs={[]} terminals={[]} scopeKey={1} open={open}>
      {markdown}
    </MobileAgentMessageProvider>
  )
  const pressable = (words: string) =>
    root.find((node) => typeof node.props.onPress === 'function' && textOf(node) === words)
  act(() => pressable('the build worker').props.onPress())
  act(() => pressable('ctx_9f8e7d6c').props.onPress())
  act(() => pressable('orca_session_id:chat-4242').props.onPress())
  expect(opened.map((sender) => sender.party)).toEqual([
    { address: 'dispatch:ctx_0a1b2c3d', terminalHandle: null, orcaSessionId: null },
    { address: 'dispatch:ctx_9f8e7d6c', terminalHandle: null, orcaSessionId: null },
    { address: 'orca_session_id:chat-4242', terminalHandle: null, orcaSessionId: 'chat-4242' }
  ])
})

it('leaves the ids plain where the screen opens no senders', () => {
  const root = draw(createElement(MobileMarkdown, { content: 'Its reviewer is ctx_9f8e7d6c.' }))
  expect(root.findAll((node) => typeof node.props.onPress === 'function')).toEqual([])
})

function item(status: BotItem['status'], state: BotItemWorkerState): BotItem {
  return makeTestBotItem(12, {
    title: 'Publish from the report page',
    status,
    links: [
      {
        kind: 'dispatch',
        ref: 'ctx_00aa11bb',
        latest: null,
        title: 'Report page publish button',
        state,
        host: null,
        startedAt: 1_000,
        settledAt: state === 'working' ? null : 2_000,
        report: null,
        pr: null
      }
    ]
  })
}

function itemRow(entry: BotItem, onOpenWorker: (worker: BotChatTreeWorker) => void) {
  return createElement(MobileBotItemRow, {
    item: entry,
    stale: false,
    unseen: false,
    checked: null,
    now: 10_000,
    disabled: false,
    onPress: () => {},
    onLongPress: () => {},
    work: { computer: 'Studio', onOpenWorker }
  })
}

it("names an In progress item's worker with its computer and state on the phone, and opens it", () => {
  const opened: BotChatTreeWorker[] = []
  const root = draw(itemRow(item('working', 'completed'), (worker) => opened.push(worker)))
  const line = root.find((node) => node.props.testID === 'fork-item-work-12')
  expect(textOf(line)).toBe('Report page publish button · Studio · finished')
  const open = line.find(
    (node) => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function'
  )
  act(() => open.props.onPress())
  expect(opened.map((worker) => worker.dispatchId)).toEqual(['ctx_00aa11bb'])
})

it('names only live workers on a Waiting item and none on a closed one', () => {
  const waiting = draw(itemRow(item('waiting', 'completed'), () => {}))
  expect(waiting.findAll((node) => node.props.testID === 'fork-item-work-12')).toEqual([])
  act(() => tree!.update(itemRow(item('waiting', 'working'), () => {})))
  expect(textOf(tree!.root.find((node) => node.props.testID === 'fork-item-work-12'))).toBe(
    'Report page publish button · Studio · working'
  )
  act(() => tree!.update(itemRow(item('done', 'working'), () => {})))
  expect(tree!.root.findAll((node) => node.props.testID === 'fork-item-work-12')).toEqual([])
})

function chat(chatId: string, fields: Partial<BotChatTreeChat>): BotChatTreeChat {
  return {
    chatId,
    origin: 'side',
    title: 'Helper (service on Runtime 1/2/2026)',
    live: 'replying',
    unread: false,
    closed: false,
    lastActiveAt: 1_000,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    ...fields
  } as BotChatTreeChat
}

it("tells a bot's listed chats with one generated title apart in the phone's host list", () => {
  const home = { worktreeId: 'home-1' } as Worktree
  const items = hostBotChatItems({
    tree: {
      chats: [
        chat('chat-a', { asked: 'File ABC-31 for the export bug' }),
        chat('chat-b', { asked: 'Summarise the release notes' }),
        chat('chat-c', { title: 'Own title', asked: 'Anything' })
      ],
      workspaceChats: {}
    },
    branches: [],
    home: { row: home, view: {} } as never,
    homeIdentity: 'local::home-1',
    hostKey: 'host',
    botId: 'bot-1',
    folds: {},
    steps: {},
    dimmed: false
  })!
  const tells = items.map((entry) => {
    const facts = entry.view.botChat!
    const root = draw(
      createElement(MobileBotChatRow, {
        home,
        facts,
        dimmed: false,
        isReadOnly: false,
        onOpen: () => {}
      })
    )
    const tell = root.findAll((node) => node.props.testID === 'fork-chat-tell')
    return [facts.chat.chatId, tell.length > 0 ? textOf(tell[0]!) : null]
  })
  expect(tells).toEqual([
    ['chat-a', 'ABC-31'],
    ['chat-b', 'Summarise the release notes'],
    ['chat-c', null]
  ])
})

function agentEntry(fields: {
  paneKey: string
  workspaceName: string
  branch: string
  parentPaneKey?: string
  bot?: HomeAgentEntry['bot']
}): HomeAgentEntry {
  return {
    worktreeId: `wt-${fields.paneKey}`,
    workspaceName: fields.workspaceName,
    repo: 'app',
    branch: fields.branch,
    agent: {
      paneKey: fields.paneKey,
      agentType: 'claude',
      state: 'working',
      prompt: 'Build it',
      taskTitle: null,
      lastAssistantMessage: null,
      parentPaneKey: fields.parentPaneKey ?? null,
      startedAt: 1_000,
      updatedAt: 2_000,
      activity: {
        listed: true,
        title: fields.workspaceName,
        status: 'working',
        sortAt: 2_000,
        unread: false,
        clearable: false,
        childOf: fields.parentPaneKey ?? null
      }
    } as never,
    ...(fields.bot ? { bot: fields.bot } : {})
  }
}

it("names the bot and the card of a bot's worker in the phone's agents list", () => {
  const bot = { id: 'bot-1', name: 'Pilot', avatar: null, chatSessionId: null }
  const input: AgentListInput = {
    hosts: [{ id: 'host-1' }],
    hostStates: { 'host-1': 'connected' },
    worktreeInfo: {
      'host-1': {
        hostId: 'host-1',
        totalWorktrees: 2,
        activeCount: 2,
        agents: [
          agentEntry({ paneKey: 'pane-home', workspaceName: 'Pilot', branch: 'main', bot }),
          agentEntry({
            paneKey: 'pane-worker',
            workspaceName: 'export-page',
            branch: 'owner/abc-31-export-page',
            parentPaneKey: 'pane-home'
          })
        ]
      }
    },
    now: 3_000
  }
  const [root] = hostAgents(input, 'host-1').roots
  const worker = root!.workers[0]!
  expect([root!.bot?.name, worker.bot?.name]).toEqual(['Pilot', 'Pilot'])
  const drawn = draw(
    createElement(MobileAgentListRows, {
      rows: [{ ...worker, depth: 0, workers: [] }],
      footer: 'workspace',
      nameDesktop: false,
      hosts: [],
      handlers: {
        onOpen: () => {},
        onLongPress: () => {},
        onSetRead: () => {},
        onClear: () => {}
      } as never
    })
  )
  const label = drawn.find(
    (node) => typeof node.props.accessibilityLabel === 'string' && node.props.onLongPress
  ).props.accessibilityLabel as string
  expect(label).toContain('Pilot · ABC-31 · export-page')
})
