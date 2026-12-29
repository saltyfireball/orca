// BAD-2163 (FORK.md "Other people's @ names no file"): Claude Code attaches the file an `@path` in
// a prompt names, with no tool call for a person or a guard to see. A backslash before the `@` keeps
// it from naming one, in the words that are not the owner's. It has to be a character people see:
// in a terminal Claude Code takes every invisible one out of the prompt before it looks for files.

// Every `@` a mention could start with: not one inside a word (an email), a path (`src/@types`), nor
// Slack's own `<@U1>`; one already behind a backslash names nothing.
const MENTION = /(?<![\w<\\/])@/g

// A terminal reads ESC and what follows it as one sequence, so `ESC \` would take the backslash away
// and `ESC [ 0 m` would hide that nothing visible comes before the `@`.
// oxlint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g

export function forkInertMentions(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(MENTION, '\\@')
}

/** The words as the chat shows and copies them; a zero-width space is how older prompts broke one. */
export function forkMentionsShown(text: string): string {
  return text.replace(/[\\\u200B]@/g, '@')
}
