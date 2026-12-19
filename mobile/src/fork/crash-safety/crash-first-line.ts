// Fork (BAD-1993): the error's name and the first line of its message, capped. Release builds ship
// minified frames, so the message ("Cannot read property 'x' of undefined") is what names the cause.
// It stays in the phone's own log and leaves only when the owner copies a report.
const MAX_FIRST_LINE = 300

export function crashFirstLine(error: unknown): string {
  try {
    if (error instanceof Error) {
      const line = String(error.message ?? '').split(/\r?\n/, 1)[0] ?? ''
      return `${error.name || 'Error'}: ${line}`.slice(0, MAX_FIRST_LINE)
    }
    return `Thrown: ${typeof error}`
  } catch {
    // A thrown value can have an unreadable message getter.
    return 'Error: (unreadable)'
  }
}
