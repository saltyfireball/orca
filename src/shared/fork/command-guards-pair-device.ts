// BAD-1374 (FORK.md "Pairing and device approval need a person"): the pair-device rule. A pairing
// link or a device approval lets another device use this computer, which a person decides; the host
// also asks the person when an agent's call gets past this.

import type { CommandGuardVerdict } from './command-guards-rules'

const onlyHelp = (args: readonly string[]): boolean =>
  args.length > 0 && args.every((arg) => arg === '--help' || arg === '-h')

/** The refusal for `orca pair` or `orca devices approve`, or null for any other orca command. */
export function pairDeviceVerdict(
  args: readonly string[],
  words: readonly string[]
): CommandGuardVerdict | null {
  const reason = pairDeviceReason(args, words)
  return reason ? { allowed: false, rule: 'pair-device', reason } : null
}

function pairDeviceReason(args: readonly string[], words: readonly string[]): string | null {
  if (words[0] === 'pair' && !onlyHelp(args.slice(args.indexOf('pair') + 1))) {
    return 'orca pair mints a link that lets another device use this computer, which only a person decides. Ask the user to run it in their own terminal.'
  }
  if (
    words[0] === 'devices' &&
    words[1] === 'approve' &&
    !onlyHelp(args.slice(args.indexOf('approve') + 1))
  ) {
    return 'orca devices approve lets a waiting device use this computer, which only a person decides. Ask the user to approve it in Settings or in their own terminal.'
  }
  return null
}
