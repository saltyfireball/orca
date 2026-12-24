// BAD-1870 (FORK.md "Pairing and device approval need a person"): which bytes written to a pane submit
// a line there. Pure. Keep electron out of this file: orcad loads it.

/** Whether `data` written to a terminal surely submits a line (a person's, which clears a mark). */
export function forkSubmitsLine(data: string | undefined, enter?: boolean): boolean {
  return enter === true || (data !== undefined && /[\r\n]/.test(data))
}

/** Whether `data` may submit a line (an agent's, which marks): any control key but tab, since a
 *  shell can bind one to accept the line (Ctrl-O runs it in bash and zsh, Esc-a holds it in zsh). */
export function forkMaySubmitLine(data: string | undefined, enter?: boolean): boolean {
  // oxlint-disable-next-line no-control-regex -- control keys are what is matched.
  return enter === true || (data !== undefined && /[\x00-\x08\x0a-\x1f]/.test(data))
}

/** Whether `data` is one escape key or report (an arrow, a mouse move): too many to read the process
 *  table for each (BAD-2107). */
export function forkIsEscapeKey(data: string): boolean {
  return data.startsWith('\x1b') && !forkSubmitsLine(data)
}
