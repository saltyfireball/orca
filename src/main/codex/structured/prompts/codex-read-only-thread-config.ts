// Kept apart from codex-structured-read-only so launch resolution skips the approval allow-list.
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'

/** A reply-only run's tools, off for its thread. */
const REPLY_ONLY_FEATURES_OFF = Object.fromEntries(
  [
    'shell_tool',
    'unified_exec',
    'view_image',
    'image_generation',
    'apps',
    'browser_use',
    'in_app_browser',
    'computer_use',
    'multi_agent',
    'memories'
  ].map((feature) => [`features.${feature}`, false])
)

/** Plugins, configured hooks (BAD-2128), web search and, for a reply-only run, every tool off. MCP servers are turned off once
 *  the app-server says which it has (`codexReadOnlyMcpOff`). */
export function codexReadOnlyThreadConfig(
  mode: ReadOnlySessionMode = 'look-around'
): Record<string, unknown> {
  return {
    'features.plugins': false,
    'features.hooks': false,
    web_search: 'disabled',
    // On Windows, disable login shells so Codex wraps PowerShell commands with -NoProfile.
    ...(process.platform === 'win32' ? { allow_login_shell: false } : {}),
    ...(mode === 'reply-only' ? REPLY_ONLY_FEATURES_OFF : {})
  }
}
