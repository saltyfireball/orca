// BAD-1372 (FORK.md "Plain terminals skip a token account"), the WSL side: upstream's
// claude-profile-wsl-router.ts sits at max-lines, so its terminal pointer is written from here.
import { posix } from 'node:path'
import type { ClaudeProfileDescriptor } from '../../claude-accounts/profiles/claude-profile-paths'
import type { ClaudeProfileRouterSettings } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { findClaudeAccount } from '../../claude-accounts/selection/runtime-selection'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  claudeGuestFolderHasInteractiveLogin,
  claudeTerminalPointerPath
} from './claude-terminal-route'

export { claudeTerminalPointerPath }

export type TerminalPointerWriter = (
  distro: string,
  home: string,
  profile: ClaudeProfileDescriptor | null
) => Promise<void>

/** Plain terminals skip a token account whose guest folder has no login. */
export async function writeTerminalPointer(
  args: { getSettings: () => ClaudeProfileRouterSettings },
  writePointer: (distro: string, pointer: string, home: string) => Promise<void>,
  distro: string,
  pointer: string,
  profile: ClaudeProfileDescriptor | null
): Promise<void> {
  const token = profile && findClaudeAccount(args.getSettings(), profile.accountId)?.tokenAuth
  const follows =
    profile &&
    (!token ||
      (await claudeGuestFolderHasInteractiveLogin(
        toWindowsWslPath(posix.join(profile.home, '.credentials.json'), distro)
      )))
  await writePointer(distro, claudeTerminalPointerPath(pointer), follows ? profile.home : '')
}
