// BAD-1950: Blackfish's tile for every built-in icon (FORK.md "Blackfish art").
import { FORK_APP_ICON_URLS } from '@/fork/brand/fork-brand-art'
import {
  CUSTOM_APP_ICON_ID,
  DEFAULT_APP_ICON_ID,
  normalizeAppIconId
} from '../../../../../shared/app-lifecycle/identity/app-icon'

export const APP_ICON_URLS = FORK_APP_ICON_URLS

/** The built-in icon the app shows; a custom icon falls back to Classic, as main does when its file is gone. */
export function getBuiltInAppIconUrl(value: unknown): string {
  const id = normalizeAppIconId(value)
  return APP_ICON_URLS[id === CUSTOM_APP_ICON_ID ? DEFAULT_APP_ICON_ID : id]
}
