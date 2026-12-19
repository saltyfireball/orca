// Fork (BAD-1996): a React Native stand-in for the host data harness. Every view is an inert host
// element that draws its children, and lists draw every item through the screen's own renderItem,
// so each row the screen would draw from host data is drawn.
import { createElement, Fragment, type ReactNode } from 'react'

type Props = Record<string, unknown> & { children?: unknown }
type RenderItem = (info: { item: unknown; index: number; section?: unknown }) => ReactNode

export function host(name: string) {
  return function NativeHost(props: Props): ReactNode {
    const { children, ...rest } = props
    return createElement(
      name,
      rest,
      typeof children === 'function'
        ? (children as (state: { pressed: boolean }) => ReactNode)({ pressed: false })
        : (children as ReactNode)
    )
  }
}

function element(value: unknown): ReactNode {
  if (!value) {
    return null
  }
  return typeof value === 'function'
    ? createElement(value as () => ReactNode)
    : (value as ReactNode)
}

function FlatList(props: Props): ReactNode {
  const data = (props.data as readonly unknown[] | undefined) ?? []
  const renderItem = props.renderItem as RenderItem | undefined
  const key = props.keyExtractor as ((item: unknown, index: number) => string) | undefined
  return createElement(
    'FlatList',
    null,
    element(props.ListHeaderComponent),
    data.length === 0 ? element(props.ListEmptyComponent) : null,
    data.map((item, index) =>
      createElement(
        Fragment,
        { key: key ? key(item, index) : String(index) },
        renderItem?.({ item, index })
      )
    ),
    element(props.ListFooterComponent)
  )
}

function SectionList(props: Props): ReactNode {
  type Section = { key?: string; data: readonly unknown[] }
  const sections = (props.sections as readonly Section[] | undefined) ?? []
  const renderItem = props.renderItem as RenderItem | undefined
  const header = props.renderSectionHeader as
    | ((info: { section: Section }) => ReactNode)
    | undefined
  const footer = props.renderSectionFooter as
    | ((info: { section: Section }) => ReactNode)
    | undefined
  const key = props.keyExtractor as ((item: unknown, index: number) => string) | undefined
  return createElement(
    'SectionList',
    null,
    element(props.ListHeaderComponent),
    sections.length === 0 ? element(props.ListEmptyComponent) : null,
    sections.map((section, sectionIndex) =>
      createElement(
        Fragment,
        { key: section.key ?? String(sectionIndex) },
        header?.({ section }),
        section.data.map((item, index) =>
          createElement(
            Fragment,
            { key: key ? key(item, index) : String(index) },
            renderItem?.({ item, index, section })
          )
        ),
        footer?.({ section })
      )
    ),
    element(props.ListFooterComponent)
  )
}

class AnimatedValue {
  constructor(private value = 0) {}
  setValue(value: number): void {
    this.value = value
  }
  interpolate(): AnimatedValue {
    return this
  }
  addListener(): string {
    return ''
  }
  removeListener(): void {}
  removeAllListeners(): void {}
  stopAnimation(): void {}
  __getValue(): number {
    return this.value
  }
}

const animation = () => ({ start: (done?: () => void) => done?.(), stop() {}, reset() {} })
export const subscription = () => ({ remove() {} })

export function phoneCompatNative(): Record<string, unknown> {
  const named: Record<string, unknown> = {
    FlatList,
    SectionList,
    VirtualizedList: FlatList,
    Platform: {
      OS: 'ios',
      Version: '27.3',
      isPad: false,
      select: (options: Record<string, unknown>) => options.ios ?? options.native ?? options.default
    },
    StyleSheet: {
      create: <T>(styles: T): T => styles,
      flatten: (style: unknown) => style,
      compose: (a: unknown, b: unknown) => [a, b],
      hairlineWidth: 1,
      absoluteFill: {},
      absoluteFillObject: {}
    },
    Alert: { alert() {}, prompt() {} },
    Animated: {
      Value: AnimatedValue,
      ValueXY: AnimatedValue,
      View: host('Animated.View'),
      Text: host('Animated.Text'),
      ScrollView: host('Animated.ScrollView'),
      FlatList,
      SectionList,
      timing: animation,
      spring: animation,
      decay: animation,
      sequence: animation,
      parallel: animation,
      loop: animation,
      delay: animation,
      event: () => () => {},
      createAnimatedComponent: (component: unknown) => component
    },
    AppState: { currentState: 'active', addEventListener: subscription },
    Appearance: { getColorScheme: () => 'dark', addChangeListener: subscription },
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      isScreenReaderEnabled: () => Promise.resolve(false),
      addEventListener: subscription,
      announceForAccessibility() {}
    },
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
      addEventListener: subscription
    },
    PixelRatio: { get: () => 3, roundToNearestPixel: (n: number) => n, getFontScale: () => 1 },
    Easing: new Proxy({}, { get: () => (v: unknown) => (typeof v === 'number' ? v : () => 0) }),
    I18nManager: { isRTL: false },
    InteractionManager: { runAfterInteractions: (fn?: () => void) => (fn?.(), { cancel() {} }) },
    Keyboard: { addListener: subscription, dismiss() {} },
    Linking: { openURL: () => Promise.resolve(), addEventListener: subscription },
    LayoutAnimation: { configureNext() {}, create: () => ({}), Presets: {} },
    Share: { share: () => Promise.resolve({}) },
    Vibration: { vibrate() {} },
    NativeModules: {},
    TurboModuleRegistry: { get: () => null, getEnforcing: () => ({}) },
    useColorScheme: () => 'dark',
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    findNodeHandle: () => null,
    processColor: (color: unknown) => color
  }
  const native: Record<string, unknown> = new Proxy(named, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') {
        return undefined
      }
      if (name === 'default') {
        return native
      }
      if (name === '__esModule') {
        return true
      }
      if (name in target) {
        return target[name]
      }
      // Any other view is an inert host element named after it.
      if (/^[A-Z]/.test(name)) {
        target[name] = host(name)
        return target[name]
      }
      return undefined
    },
    has: (target, name) => typeof name === 'string' && (name in target || /^[A-Z]/.test(name))
  })
  return native
}

/** A builder API (react-native-gesture-handler's Gesture): every member returns the same builder. */
export function chainable(): Record<string, unknown> {
  const builder: Record<string, unknown> = new Proxy(function builderFn() {} as never, {
    get: (_, name) => (name === 'then' || typeof name !== 'string' ? undefined : () => builder),
    apply: () => builder
  })
  return builder
}
