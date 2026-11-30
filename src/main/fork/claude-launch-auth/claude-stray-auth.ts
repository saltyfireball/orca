// BAD-1192: which chats run on auth their account did not set. A launch now never carries the
// shell's auth (claude-inherited-auth), but a provider an earlier build started can survive a quit
// (chat survive) and be adopted with the token it inherited then. Its launch fingerprint names the
// env it got; whatever auth it names that this host's launch of the chat would not carry is stray.
import { chatSurviveEntryForSession } from '../chat-survive/chat-survive-registry'
import type { ChatSurviveLaunchPrint } from '../chat-survive/chat-survive-launch-hash'
import { CLAUDE_ENDPOINT_ENV_VARS, claudeAuthEnvNames } from './claude-inherited-auth'

/** Per chat, the auth names its latest launch carried: the account's own, or the user's settings. */
const launched = new Map<string, readonly string[]>()
/** BAD-1202: per chat, the shell auth its latest System default launch kept (no login of its own). */
const shellKept = new Map<string, readonly string[]>()

/** Called once a launch's env is final; every auth name in it is the account's, the user's, or the
 *  shell's that a System default with no login of its own keeps (`shellAuth`). */
export function noteClaudeLaunchAuth(
  sessionId: string,
  env: Readonly<Record<string, string | undefined>>,
  shellAuth: readonly string[] = []
): void {
  launched.set(sessionId, claudeAuthEnvNames(env))
  if (shellAuth.length > 0) {
    shellKept.set(sessionId, shellAuth)
  } else {
    shellKept.delete(sessionId)
  }
}

/** The shell auth the chat's System default launch runs on, by name; empty when none. */
export function forkClaudeShellAuth(sessionId: string): string[] {
  return [...(shellKept.get(sessionId) ?? [])]
}

const ENV_PART = 'env:'

function printEnvNames(print: ChatSurviveLaunchPrint): string[] {
  return Object.keys(print.parts)
    .filter((name) => name.startsWith(ENV_PART))
    .map((name) => name.slice(ENV_PART.length))
}

/** The stray names of one launch fingerprint against the names a launch of it now carries. */
export function strayAuthOfPrint(
  print: ChatSurviveLaunchPrint,
  carried: readonly string[]
): string[] {
  const names = printEnvNames(print)
  // A gateway's or cloud provider's auth is not an Anthropic login; it stays where it is.
  if (names.some((name) => CLAUDE_ENDPOINT_ENV_VARS.includes(name))) {
    return []
  }
  const present = Object.fromEntries(names.map((name) => [name, '1']))
  return claudeAuthEnvNames(present, 'linux').filter((name) => !carried.includes(name))
}

/**
 * The auth the chat's running provider got that its launch would not give it now, sorted; empty
 * when there is none or nothing to read (no running provider, or one with no fingerprint).
 */
export function forkClaudeStrayAuth(sessionId: string): string[] {
  const carried = launched.get(sessionId)
  const print = chatSurviveEntryForSession(sessionId)?.record.launch
  if (!carried || !print) {
    return []
  }
  return strayAuthOfPrint(print, carried)
}
