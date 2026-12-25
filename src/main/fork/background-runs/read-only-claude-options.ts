// BAD-2128 (FORK.md "A look-around starts no project program"): a read-only run's Claude options,
// fitted to what else decides the launch.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { ClaudeReadOnlyOptions } from '../../claude/claude-structured-read-only-options'
import { hasManagedMcpPolicy, writePrivateLaunchFile } from '../mcp-profiles/mcp-launch-files'
import { forkMcpLoadedState } from '../mcp-profiles/mcp-profiles-service'

/** The user's `--settings` argument (inline JSON or a file) as an object; null when unreadable. */
async function readUserSettings(
  value: string,
  cwd: string
): Promise<Record<string, unknown> | null> {
  try {
    const inline = value.trimStart().startsWith('{')
    const parsed: unknown = JSON.parse(inline ? value : await readFile(resolve(cwd, value), 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? { ...parsed }
      : null
  } catch {
    return null
  }
}

/**
 * - Claude Code takes one `--settings`, so the run's own would replace the user's argument, which may
 *   hold their sign-in: both go in one file only the user can read.
 * - Claude Code does not start with `--strict-mcp-config` beside an enterprise MCP policy, which
 *   already loads the policy's servers alone.
 */
export async function forkReadOnlyClaudeOptions<T extends ClaudeReadOnlyOptions>(
  options: T,
  launch: { sessionId: string; cwd: string; userSettings?: string | null }
): Promise<T> {
  const fitted = { ...options }
  if (await hasManagedMcpPolicy()) {
    delete fitted.strictMcpConfig
  }
  const user = launch.userSettings ? await readUserSettings(launch.userSettings, launch.cwd) : null
  const state = user && (await forkMcpLoadedState())
  if (state && typeof options.settings === 'object') {
    try {
      fitted.settings = await writePrivateLaunchFile(
        state.launchFolder,
        `${launch.sessionId}-settings`,
        { ...user, ...options.settings }
      )
    } catch (error) {
      console.warn('[fork-look-around] the --settings argument is left out', error)
    }
  }
  return fitted
}
