// BAD-2303 (FORK.md "Command guards"): the line a terminal holds after what `orca terminal send` typed
// into it, so a command sent in parts is judged whole when Enter is sent. In memory only. Pure.

/** Past this a line is no command anyone types; its end is what gets judged. */
const MAX_LINE = 64 * 1024

const lines = new Map<string, string>()

type TypedLine = {
  /** What Enter runs, or null when this send runs nothing. */
  submitted: string | null
  /** What stays on the prompt after it. */
  left: string
}

/** Return, newline and Ctrl-O run the line; Ctrl-C and Ctrl-U empty it, Ctrl-W its last word. */
export function typeInto(line: string, text: string): TypedLine {
  let submitted: string | null = null
  let left = line
  // oxlint-disable-next-line no-control-regex -- arrows and paste marks type nothing.
  const typed = text.replace(/\x1b\[[0-9;?]*[@-~]/g, '')
  // oxlint-disable-next-line no-control-regex -- control keys are what is read.
  for (const [key] of typed.matchAll(/[^\x00-\x1f\x7f]+|[\s\S]/g)) {
    if (key === '\r' || key === '\n' || key === '\x0f') {
      submitted = submitted === null ? left : `${submitted}\n${left}`
      left = ''
    } else if (key === '\x03' || key === '\x15') {
      left = ''
    } else if (key === '\x7f' || key === '\b') {
      left = left.slice(0, -1)
    } else if (key === '\x17') {
      left = left.replace(/\S*\s*$/, '')
    } else if (key === '\t' || key >= ' ') {
      left = (left + key).slice(-MAX_LINE)
    }
  }
  return { submitted, left }
}

export const lineIn = (ptyId: string): string => lines.get(ptyId) ?? ''

export function keepLine(ptyId: string, line: string): void {
  if (line === '') {
    lines.delete(ptyId)
  } else {
    lines.set(ptyId, line)
  }
}
