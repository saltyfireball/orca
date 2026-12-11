// BAD-1727 (FORK.md "Pairing and device approval need a person", `orca pair mobile`): upstream's
// `orca pair mobile` opens Settings > Mobile, which generates the phone QR as it opens (a live phone
// link, and the host opened to the network), with no question for an agent. An agent's open now
// waits for a person, as `orca pair --mobile` does; with `--target-host` the QR comes from the paired
// server, whose phone link method also waits for a person when the orca CLI asks it by hand.
import type { PairingCallerReport } from '../../../shared/fork/pairing-person'
import { forkRequirePairingPerson, type GateContext } from './pairing-person-gate'
import { forkByHandPerson } from './rpc-by-hand-person'

function openDetail(environmentId: string | undefined): string {
  const where = environmentId && environmentId !== 'local' ? ` for ${environmentId}` : ''
  return `Phone pairing: Settings > Mobile opens and shows a pairing QR${where}.`
}

/** desktop.openMobilePairing: returns at once for a person; for an agent, after a person's yes. */
export async function forkMobilePairingOpenPerson(
  ctx: GateContext,
  environmentId: string | undefined,
  report: PairingCallerReport
): Promise<void> {
  await forkRequirePairingPerson(
    ctx,
    'pair-mobile',
    { agentMarker: report.callerAgentMarker, terminalHandle: report.callerTerminalHandle },
    openDetail(environmentId)
  )
}

/** pairing.pairedDesktop.createMobileOffer: a paired window's goes at once; the orca CLI's waits. */
export async function forkPairedDesktopMobileOfferPerson(ctx: GateContext): Promise<void> {
  await forkByHandPerson(
    ctx,
    'pair-mobile',
    'phone pairing',
    'Phone pairing: a phone link on this host for a paired computer.'
  )
}
