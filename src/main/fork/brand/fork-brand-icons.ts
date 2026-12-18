// Blackfish art (BAD-1950, FORK.md "Blackfish art"): the one place main takes its app, dock, window
// and menu bar images from. Upstream's Orca images stay in resources/ for merges; its references
// (app-icon.ts, async-window-icon.ts, finishing-window.ts, mac-menu-bar-image.ts) read these.
import blackfishIco from '../../../../resources/fork/brand/build/icon.ico?asset'
import blackfishIcon from '../../../../resources/fork/brand/blackfish-icon.png?asset'
import blackfishMacIcon from '../../../../resources/fork/brand/blackfish-icon-mac.png?asset'
import blackfishMacDockIcon from '../../../../resources/fork/brand/blackfish-icon-mac.png?asset&asarUnpack'
import menuBarIcon from '../../../../resources/fork/brand/tray/blackfish-menu-barTemplate.png?asset&asarUnpack'
import menuBarIconRetina from '../../../../resources/fork/brand/tray/blackfish-menu-barTemplate@2x.png?asset&asarUnpack'
import type { BuiltInAppIconId } from '../../../shared/app-lifecycle/identity/app-icon'

const isMac = process.platform === 'darwin'

/** The -mac file sits in Apple's 824/1024 tile; Windows and Linux take the full tile. */
export const FORK_APP_ICON_PATH = isMac ? blackfishMacIcon : blackfishIcon

/** Every built-in choice is Blackfish: upstream's watercolor and blue Orca are not offered. */
export const FORK_APP_ICON_PATHS = {
  classic: FORK_APP_ICON_PATH,
  watercolor: FORK_APP_ICON_PATH,
  blue: FORK_APP_ICON_PATH
} satisfies Record<BuiltInAppIconId, string>

export const FORK_MAC_DOCK_ICON_PATHS = {
  watercolor: blackfishMacDockIcon,
  blue: blackfishMacDockIcon
} satisfies Record<Exclude<BuiltInAppIconId, 'classic'>, string>

/** The installer's multi-size icon, which Windows' update window shows (finishing-window.ts). */
export const FORK_WINDOWS_ICO_PATH = blackfishIco

export const FORK_MENU_BAR_ICON_PATH = menuBarIcon
export const FORK_MENU_BAR_ICON_RETINA_PATH = menuBarIconRetina
