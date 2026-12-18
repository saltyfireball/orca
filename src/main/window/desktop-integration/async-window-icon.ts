import { access } from 'node:fs/promises'
import type { BrowserWindow } from 'electron'
// BAD-1950: Blackfish's art for every built-in icon (FORK.md "Blackfish art").
import { FORK_APP_ICON_PATHS } from '../../fork/brand/fork-brand-icons'
import {
  CUSTOM_APP_ICON_ID,
  normalizeAppIconId,
  type BuiltInAppIconId
} from '../../../shared/app-lifecycle/identity/app-icon'
import { getCustomAppIconPath } from './custom-app-icon'

const isMac = process.platform === 'darwin'

function builtinIconPath(iconId: BuiltInAppIconId): string {
  return FORK_APP_ICON_PATHS[iconId]
}

/** Resolve the window icon path without synchronous fs calls. */
export async function resolveAsyncWindowIconPath(value: unknown): Promise<string> {
  const iconId = normalizeAppIconId(value)
  if (iconId !== CUSTOM_APP_ICON_ID) {
    return builtinIconPath(iconId)
  }
  const customPath = getCustomAppIconPath()
  try {
    await access(customPath)
    return customPath
  } catch {
    return builtinIconPath('classic')
  }
}

/** Apply the configured app icon to a newly created non-macOS window asynchronously. */
export function applyAsyncWindowIcon(window: BrowserWindow, value: unknown): void {
  if (isMac) {
    return
  }
  void resolveAsyncWindowIconPath(value)
    .then((iconPath) => {
      if (!window.isDestroyed()) {
        window.setIcon(iconPath)
      }
    })
    .catch(() => {})
}
