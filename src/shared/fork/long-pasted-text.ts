// Fork (BAD-1996): a long pasted value for the release checks. A 60 KB phone log pasted into a chat
// made the brand step build a RegExp from it, and the desktop would not draw chats (BAD-1994).

/** About `size` characters of pasted log naming the product, with RegExp special characters and CRLF. */
export function longPastedText(label: string, size = 100_000): string {
  const line = (i: number) =>
    `Orca Mobile diagnostics ${label}-${i} (a.b*c+d?e^f$g{h}i|j[k]l\\m) Blackfish 0.0.78 Orca Box rtt=${i % 50}ms\r\n`
  const lines: string[] = []
  let length = 0
  for (let i = 0; length < size; i += 1) {
    const next = line(i)
    lines.push(next)
    length += next.length
  }
  return lines.join('')
}
