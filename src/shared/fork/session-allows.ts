// Fork BAD-2322: how a card and a chat app say what "Allow for this session" allows.

/** More rules than this show as a count, with all of them behind Details. */
export const FORK_SESSION_ALLOWS_LISTED = 4

export const FORK_SESSION_ALLOWS_LEAD = 'If allowed for this session:'
export const FORK_SESSION_ALLOWS_NONE = 'only this request. The agent gave no rule to keep.'

/** The lines a chat app adds; `fence` keeps a markdown app from reading a rule as formatting. */
export function forkSessionAllowsText(
  allows: readonly string[],
  fence: (text: string) => string
): string {
  return `${FORK_SESSION_ALLOWS_LEAD}\n${fence(allows.map((rule) => `- ${rule}`).join('\n'))}`
}

export const forkSessionAllowsElsewhere = (count: number): string =>
  `Allow for this session would keep ${count} ${count === 1 ? 'rule' : 'rules'}, too long to show here. Open the request in Orca to read and allow ${count === 1 ? 'it' : 'them'}.`
