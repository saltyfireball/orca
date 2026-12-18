// Blackfish art (BAD-1950, FORK.md "Blackfish art"): the one place the renderer takes Blackfish's
// images from. Upstream's Orca images stay in resources/ for merges; its references (titlebar,
// onboarding, landing, settings, Help menu, app icon picker) read these.
import markUrl from '../../../../../resources/fork/brand/blackfish-mark.svg'
import markColorUrl from '../../../../../resources/fork/brand/blackfish-mark-color.svg'
import iconUrl from '../../../../../resources/fork/brand/blackfish-icon.png?url'
import type {
  AppIconId,
  BuiltInAppIconId
} from '../../../../shared/app-lifecycle/identity/app-icon'

/** White on clear, a drop-in for upstream's logo.svg (same `invert dark:invert-0` use). */
export const FORK_BRAND_MARK_URL: string = markUrl
/** The mark in its pink to violet gradient, for dark brand surfaces (landing, onboarding). */
export const FORK_BRAND_MARK_COLOR_URL: string = markColorUrl
/** The Windows and Linux app tile. */
export const FORK_BRAND_ICON_URL: string = iconUrl

export const FORK_APP_ICON_URLS = {
  classic: iconUrl,
  watercolor: iconUrl,
  blue: iconUrl
} satisfies Record<BuiltInAppIconId, string>

/** Upstream's watercolor and blue Orca are not offered: Blackfish has one built-in icon. */
export const FORK_BUILT_IN_APP_ICON_IDS: readonly AppIconId[] = ['classic']

/** The maker's brand kit ink and hairline, behind the mark where the brand shows (not the app theme). */
export const FORK_BRAND_INK = '#0b0b0c'
export const FORK_BRAND_LINE = '#2a2926'
