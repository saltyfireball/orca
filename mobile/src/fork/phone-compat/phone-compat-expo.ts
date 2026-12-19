// Fork (BAD-1996): Expo's and Reanimated's runtime for the host data harness, with no device behind it.
import { chainable, host, subscription } from './phone-compat-native'

/** A native module with no device behind it: every member is a function that does nothing. */
export function inertNativeModule(): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get: (_, name) => (name === 'then' || typeof name !== 'string' ? undefined : () => undefined),
      has: (_, name) => typeof name === 'string' && name !== 'then'
    }
  )
}

class InertEmitter {
  addListener(): { remove: () => void } {
    return { remove() {} }
  }
  removeListener(): void {}
  removeAllListeners(): void {}
  removeSubscription(): void {}
  emit(): void {}
  listenerCount(): number {
    return 0
  }
}

/** The `expo` package's runtime surface the app's Expo modules import, with no device behind it. */
export function phoneCompatExpo(): Record<string, unknown> {
  return {
    __esModule: true,
    UnavailabilityError: class UnavailabilityError extends Error {
      constructor(moduleName: string, propertyName: string) {
        super(`${moduleName}.${propertyName} is not available`)
      }
    },
    CodedError: class CodedError extends Error {
      constructor(
        public code: string,
        message: string
      ) {
        super(message)
      }
    },
    EventEmitter: InertEmitter,
    NativeModule: InertEmitter,
    SharedObject: InertEmitter,
    SharedRef: InertEmitter,
    requireNativeModule: inertNativeModule,
    requireOptionalNativeModule: () => null,
    requireNativeViewManager: () => 'NativeView',
    registerWebModule: (module: unknown) => module,
    Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
    isRunningInExpoGo: () => false,
    useEvent: () => undefined,
    useEventListener: () => {},
    registerRootComponent: () => {}
  }
}

const LOCALE = { languageTag: 'en-US', languageCode: 'en', regionCode: 'US', textDirection: 'ltr' }

/** An Expo package with no device behind it: functions do nothing (an ...Async one resolves), and a
 *  capitalized export is an enum whose members are their own names. */
export function inertExpoPackage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const own: Record<string, unknown> = {
    getLocales: () => [LOCALE],
    useLocales: () => [LOCALE],
    getCalendars: () => [{ calendar: 'gregory', timeZone: 'UTC', uses24hourClock: false }],
    useCalendars: () => [{ calendar: 'gregory', timeZone: 'UTC', uses24hourClock: false }],
    ...overrides
  }
  const pkg: Record<string, unknown> = new Proxy(own, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') {
        return undefined
      }
      if (name in target) {
        return target[name]
      }
      if (name === '__esModule') {
        return true
      }
      if (name === 'default') {
        return pkg
      }
      if (/^[A-Z]/.test(name)) {
        return new Proxy(
          {},
          { get: (_, member) => (typeof member === 'string' ? member : undefined) }
        )
      }
      if (name.endsWith('Async')) {
        return () => Promise.resolve(undefined)
      }
      return /^(add|subscribe)|Listener$/.test(name) ? subscription : () => undefined
    },
    has: (_, name) => typeof name === 'string' && name !== 'then'
  })
  return pkg
}

/** react-native-reanimated with no UI thread: shared values hold plain values, animations are their
 *  target, and animated views are inert hosts. */
export function phoneCompatReanimated(): Record<string, unknown> {
  const own: Record<string, unknown> = {
    useSharedValue: (initial: unknown) => ({ value: initial }),
    useAnimatedStyle: () => ({}),
    useAnimatedProps: () => ({}),
    useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
    useAnimatedReaction: () => {},
    useAnimatedRef: () => ({ current: null }),
    useReducedMotion: () => false,
    cancelAnimation: () => {},
    createAnimatedComponent: (component: unknown) => component,
    Easing: new Proxy({}, { get: () => () => () => 0 }),
    ReduceMotion: { System: 'system', Always: 'always', Never: 'never' }
  }
  const pkg: Record<string, unknown> = new Proxy(own, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') {
        return undefined
      }
      if (name in target) {
        return target[name]
      }
      if (name === '__esModule') {
        return true
      }
      if (name === 'default') {
        return pkg
      }
      if (/^[A-Z]/.test(name)) {
        // Layout animations (FadeIn.duration(...)) chain; views are inert hosts.
        return /^(Fade|Slide|Zoom|Layout|Linear|Bounce|Flip|Stretch|Pinwheel|Rotate|Roll|Light|Curved|Entering|Exiting)/.test(
          name
        )
          ? chainable()
          : host(name)
      }
      return (value: unknown) => value
    },
    has: (_, name) => typeof name === 'string' && name !== 'then'
  })
  return pkg
}
