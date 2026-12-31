// BAD-2301 (FORK.md "Other people's $name loads no skill in Codex"): `quoted` counts from the start of the
// message's own words, so a Codex chat's words are escaped before Orca puts any context ahead of them.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { forkInertSkills } from '#shared/fork/inert-mentions'
import { withEscapedCommands } from '../../acp/turns/acp-prompt-content'

/** `body` as `provider` reads it: for Codex, no `$name` in its quoted spans loads a skill. */
export function forkMessageWordsFor(
  provider: string | undefined,
  body: AgentJournalMessageItem
): AgentJournalMessageItem {
  if (provider !== 'codex' || !body.quoted?.length) {
    return body
  }
  const { quoted: _escaped, ...inert } = withEscapedCommands(body, undefined, forkInertSkills)
  return inert
}

/** Context Orca puts ahead of the words that repeats others: history, results, names. */
export function forkContextFor(
  provider: string | undefined,
  parts: readonly string[]
): readonly string[] {
  return provider === 'codex' ? parts.map(forkInertSkills) : parts
}
