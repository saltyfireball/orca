// @vitest-environment happy-dom
// BAD-2004: the phone's Items list row draws the agent-written title, the Needs you question line and
// the Waiting line with hidden and direction characters as [U+XXXX] marks, as the item page's ask
// card does (BAD-1924); plain words are drawn as written.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/items/bot-item.test-fixture'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('react-native-svg', () =>
  Object.fromEntries(
    ['Svg', 'Circle', 'ClipPath', 'Defs', 'G', 'Line', 'Path', 'Polyline', 'Rect', 'Image']
      .map((name) => [name, name])
      .concat([['default', 'Svg']])
  )
)
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({
  useReducedMotionEnabled: () => true,
  useReduceMotion: () => true
}))

import { MobileBotItemRow } from '../../bots/items/MobileBotItemRow'

const RLO = '‮'
const ZWSP = '​'

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

function draw(item: BotItem): ReactTestInstance {
  act(() => {
    tree = create(
      createElement(MobileBotItemRow, {
        item,
        stale: false,
        unseen: false,
        checked: null,
        now: 10_000,
        disabled: false,
        onPress: () => {},
        onLongPress: () => {}
      })
    )
  })
  return tree!.root
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('')
}

/** Every string the row draws, and every accessibility label it carries. */
function shown(root: ReactTestInstance): string {
  const labels = root
    .findAll((node) => typeof node.props.accessibilityLabel === 'string')
    .map((node) => String(node.props.accessibilityLabel))
  return [textOf(root), ...labels].join('|')
}

function asking(title: string, question: string): BotItem {
  return makeTestBotItem(7, {
    title,
    status: 'needs_you',
    question: { eventId: 'e7', text: '', decisions: [{ question, replies: [] }] }
  })
}

it('marks a direction override in the title and the question line of a Needs you row', () => {
  const root = draw(asking(`Rename the ${RLO}gnp.exe file`, `Delete ${ZWSP}the backups?`))
  const text = shown(root)
  expect(text).toContain('Rename the [U+202E]gnp.exe file')
  expect(text).toContain('Delete [U+200B]the backups?')
  expect(text).not.toContain(RLO)
  expect(text).not.toContain(ZWSP)
})

it("marks a Waiting row's line", () => {
  const root = draw(
    makeTestBotItem(8, {
      title: 'Ship the build',
      status: 'waiting',
      wait: { text: `On the ${RLO}review`, at: 0 }
    })
  )
  expect(shown(root)).toContain('On the [U+202E]review')
})

it('draws plain words as written', () => {
  const root = draw(asking('Publish from the report page', 'Use the new layout?'))
  const text = shown(root)
  expect(text).toContain('Publish from the report page')
  expect(text).toContain('Use the new layout?')
  expect(text).not.toContain('[U+')
})
