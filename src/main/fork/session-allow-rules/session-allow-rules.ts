// Fork BAD-2322 (FORK.md): what Claude's own suggestions let through behind "Allow for this session",
// in words for the card. The answer still sends the suggestions themselves.
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import type { AgentJournalApprovalItem } from '#shared/agent-session/journal/agent-session-journal-types'

type Rule = { toolName: string; ruleContent?: string }

const MAX_RULES = 64
const MAX_RULE_BYTES = 2048
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell'])
const FILE_WORDS: Readonly<Record<string, string>> = {
  Read: 'Read',
  Edit: 'Edit',
  Write: 'Write',
  NotebookEdit: 'Edit notebooks'
}

function ruleWords({ toolName, ruleContent }: Rule, command: unknown): string {
  if (!ruleContent) {
    return COMMAND_TOOLS.has(toolName) ? `Every ${toolName} command` : `Every use of ${toolName}`
  }
  if (COMMAND_TOOLS.has(toolName)) {
    if (ruleContent.endsWith(':*')) {
      return `${toolName} commands starting with: ${ruleContent.slice(0, -2)}`
    }
    if (ruleContent.includes('*')) {
      return `${toolName} commands matching: ${ruleContent}`
    }
    return ruleContent === command
      ? 'This exact command'
      : `This exact ${toolName} command: ${ruleContent}`
  }
  const files = FILE_WORDS[toolName]
  if (files) {
    // Claude writes an absolute path with a second slash in front.
    const path = ruleContent.startsWith('//') ? ruleContent.slice(1) : ruleContent
    return path.endsWith('/**')
      ? `${files} in the folder: ${path.slice(0, -3) || '/'}`
      : `${files} files matching: ${path}`
  }
  return toolName === 'WebFetch' && ruleContent.startsWith('domain:')
    ? `Fetch pages from: ${ruleContent.slice('domain:'.length)}`
    : `${toolName}: ${ruleContent}`
}

function suggestionWords(update: PermissionUpdate, command: unknown): string[] {
  switch (update.type) {
    case 'addRules':
    case 'replaceRules': {
      const verdict =
        update.behavior === 'deny' ? 'Refuse: ' : update.behavior === 'ask' ? 'Ask first: ' : ''
      const words = update.rules.map((rule) => `${verdict}${ruleWords(rule, command)}`)
      return update.type === 'replaceRules'
        ? ['Replaces the rules this chat has now', ...words]
        : words
    }
    case 'removeRules':
      return update.rules.map((rule) => `Drops the rule: ${ruleWords(rule, command)}`)
    case 'addDirectories':
      return update.directories.map((folder) => `Work in the folder: ${folder}`)
    case 'removeDirectories':
      return update.directories.map((folder) => `Leaves the folder: ${folder}`)
    case 'setMode':
      return [
        update.mode === 'acceptEdits'
          ? 'Every file edit in this chat (Accept edits)'
          : `Moves this chat to the mode: ${update.mode}`
      ]
  }
}

/** `body` saying what its lasting answer allows; one whose rules are too long to show has no such answer. */
export function forkApprovalWithSessionAllows(
  body: AgentJournalApprovalItem,
  suggestions: readonly PermissionUpdate[],
  command: unknown
): AgentJournalApprovalItem {
  if (!body.options.some(({ intent }) => intent === 'allow_always')) {
    return body
  }
  const forkSessionAllows = [
    ...new Set(suggestions.flatMap((update) => suggestionWords(update, command)))
  ]
  return forkSessionAllows.length <= MAX_RULES &&
    forkSessionAllows.every((words) => Buffer.byteLength(words) <= MAX_RULE_BYTES)
    ? { ...body, forkSessionAllows }
    : { ...body, options: body.options.filter(({ intent }) => intent !== 'allow_always') }
}
