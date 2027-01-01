// BAD-2357: Claude Code can send a cut-off request when its history holds a NUL or another control
// character, and every later turn then fails too. So Claude reads each one as its visible symbol.
// Tab, line feed and carriage return stay; the chat keeps the text as it was written.

// oxlint-disable-next-line no-control-regex -- control characters are what this shows
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/** One symbol for one character, from Unicode's Control Pictures. */
function forkVisibleControlText(text: string): string {
  return text.replace(CONTROL, (control) =>
    control === '\u007F' ? '\u2421' : String.fromCharCode(0x2400 + control.charCodeAt(0))
  )
}

/** A prompt's content with its text parts made safe; the same list when there is nothing to show. */
export function forkWithVisibleControlText(content: unknown[]): unknown[] {
  let changed = false
  const shown = content.map((part) => {
    if (
      typeof part !== 'object' ||
      part === null ||
      !('text' in part) ||
      typeof part.text !== 'string'
    ) {
      return part
    }
    const text = forkVisibleControlText(part.text)
    if (text === part.text) {
      return part
    }
    changed = true
    return { ...part, text }
  })
  return changed ? shown : content
}
