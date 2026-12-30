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

/** A path or a URL that stands right after its quote mark, where Claude Code reads no mention
 *  (checked with `claude -p` 2.1.356): a leading `@` (`@types/a.ts`) stays, so the path still names its file. */
export function forkInertMentionsInPath(path: string): string {
  return path.startsWith('@') ? `@${forkInertMentions(path.slice(1))}` : forkInertMentions(path)
}

/** The words as the chat shows and copies them; a zero-width space is how older prompts broke one. */
export function forkMentionsShown(text: string): string {
  return text.replace(/[\\\u200B]@/g, '@')
}

/** A model's answer without the backslashes `forkInertMentions` put in its prompt (BAD-2251). On the raw
 *  answer: in JSON a lone `\@` does not even parse. */
export function forkMentionsAnswered(raw: string): string {
  return raw.replace(/\\+@/g, '@')
}

/** BAD-2258: Codex loads the skill any `$name` in a turn names, in quotes, a fence or behind a backslash
 *  too (checked with 0.169.1), so the `$` is its JSON escape. Built from JSON text, the JSON still reads
 *  the same. An invisible character after the `$` counts as none: a terminal may take it out. */
export function forkInertSkills(text: string): string {
  return text.replace(/\$(?=\p{C}*[\w:-])/gu, '\\u0024')
}
