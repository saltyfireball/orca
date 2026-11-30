// Fork (BAD-1265): how a receiving agent reads a service's mail (`send --as-service`, BAD-742): by the
// name its card shows (BAD-1075) and the computer it came from, never as the raw address `unknown`.

/** The address Orca records for mail whose sender has no terminal or chat. */
export const NO_SENDER_ADDRESS = 'unknown'

const UNNAMED_PREFIX = 'a service on '

/** The card's name for a service that gave no `--service-name`. */
export function unnamedServiceSenderName(computer: string): string {
  return `${UNNAMED_PREFIX}${computer}`
}

/** `Cassie (service on build-box)`, or `a service on build-box` for an unnamed one. */
export function serviceSenderName(sender: { name?: string | null; computer: string }): string {
  const name = sender.name?.trim()
  return name
    ? `${name} (service on ${sender.computer})`
    : unnamedServiceSenderName(sender.computer)
}

/** From the card's saved name alone, where the computer of a named service was not kept. */
export function savedServiceSenderName(name: string): string {
  return name.startsWith(UNNAMED_PREFIX) ? name : `${name} (service)`
}
