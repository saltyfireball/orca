// BAD-2163 (FORK.md "Other people's @ names no file"): Claude Code attaches the file an `@path` in
// a prompt names, with no tool call for a person or a guard to see. A zero-width space before the
// `@` keeps it from naming one, in the words that are not the owner's.

// Every `@` a mention could start with: not one inside a word (an email), nor Slack's own `<@U1>`.
const MENTION = /(?<![\w<\u200B])@/g

export function forkInertMentions(text: string): string {
  return text.replace(MENTION, '\u200B@')
}

/** The words as the chat shows and copies them. */
export function forkMentionsShown(text: string): string {
  return text.replaceAll('\u200B@', '@')
}
