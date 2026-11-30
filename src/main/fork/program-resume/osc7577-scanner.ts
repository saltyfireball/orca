// BAD-1230: finds whole OSC 7577 (Program Resume Protocol) reports in one PTY stream, across chunks.
// Nothing is stripped: xterm ignores the unknown OSC. A report cut short or over the cap is dropped,
// as the protocol says a terminal must ignore one it did not receive whole.

const PREFIX = '\x1b]7577;'
/** Twice the protocol's 2048-byte minimum; the parser checks the body itself. */
export const OSC7577_MAX_BODY_LENGTH = 4096

type FrameEnd = { index: number; length: number; aborted?: true }

/** BEL or ST ends a frame; CAN, SUB or an ESC that is not ST aborts it; null while it can still end. */
function findFrameEnd(data: string, from: number, limit: number): FrameEnd | null {
  const end = Math.min(limit, data.length)
  for (let index = from; index < end; index++) {
    const code = data.charCodeAt(index)
    if (code === 0x07) {
      return { index, length: 1 }
    }
    if (code === 0x18 || code === 0x1a) {
      return { index, length: 1, aborted: true }
    }
    if (code === 0x1b) {
      if (index + 1 >= data.length) {
        return null
      }
      return data.charCodeAt(index + 1) === 0x5c
        ? { index, length: 2 }
        : { index, length: 0, aborted: true }
    }
  }
  return null
}

/** The longest end of `data` that could still grow into the prefix. */
function prefixCarry(data: string): string {
  const from = Math.max(0, data.length - (PREFIX.length - 1))
  const esc = data.indexOf('\x1b', from)
  if (esc === -1) {
    return ''
  }
  for (let start = esc; start < data.length; start++) {
    if (data.charCodeAt(start) === 0x1b && PREFIX.startsWith(data.slice(start))) {
      return data.slice(start)
    }
  }
  return ''
}

export type Osc7577Scanner = {
  /** The bodies of the reports that ended in this chunk, in byte order. */
  scan: (data: string) => string[]
  /** True when nothing is carried, so the scanner can be dropped. */
  idle: () => boolean
}

export function createOsc7577Scanner(): Osc7577Scanner {
  let pending = ''
  const scan = (data: string): string[] => {
    if (pending.length === 0 && !data.includes(PREFIX)) {
      pending = prefixCarry(data)
      return []
    }
    const combined = pending + data
    pending = ''
    const bodies: string[] = []
    let cursor = 0
    while (cursor < combined.length) {
      const start = combined.indexOf(PREFIX, cursor)
      if (start === -1) {
        pending = prefixCarry(combined.slice(cursor))
        break
      }
      const bodyStart = start + PREFIX.length
      const end = findFrameEnd(combined, bodyStart, bodyStart + OSC7577_MAX_BODY_LENGTH + 2)
      if (end === null) {
        // Plus one: a trailing ESC may open the ST of a body already at the cap.
        if (combined.length - bodyStart <= OSC7577_MAX_BODY_LENGTH + 1) {
          pending = combined.slice(start)
          break
        }
        cursor = bodyStart
        continue
      }
      if (!end.aborted && end.index - bodyStart <= OSC7577_MAX_BODY_LENGTH) {
        bodies.push(combined.slice(bodyStart, end.index))
      }
      cursor = end.index + end.length
    }
    return bodies
  }
  return { scan, idle: () => pending.length === 0 }
}

/** Cheap test for the output hot path: could this chunk start or continue a report? */
export function mayHoldOsc7577(data: string): boolean {
  return data.includes(PREFIX) || prefixCarry(data).length > 0
}
