// BAD-1374: the hooks pairing.createOffer and fork.devices.approve call before they grant access.
import type { RpcContext } from '../../runtime/rpc/core'
import type {
  PairingCreateOfferParams,
  PairingCreateOfferResult
} from '../../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import type {
  OwnerControlAction,
  PairingCallerReport,
  PairingPersonAction
} from '../../../shared/fork/pairing-person'
import {
  forkRequirePairingPerson,
  notifyForkPairingGranted,
  type PairingCallerEvidence
} from './pairing-person-gate'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

function offerAction(
  offer: Omit<PairingCreateOfferParams, 'callerTerminalHandle'>
): PairingPersonAction {
  if (offer.scope === 'mobile') {
    return 'pair-mobile'
  }
  return offer.grantDesktopControl === true ? 'pair-desktop-control' : 'pair-link'
}

function offerDetail(offer: Omit<PairingCreateOfferParams, 'callerTerminalHandle'>): string {
  const parts = [offer.scope === 'mobile' ? 'Phone pairing' : 'Access link']
  if (offer.grantDesktopControl === true) {
    parts.push('with desktop control')
  }
  if (offer.relay === true) {
    parts.push('through Relay')
  }
  if (offer.address) {
    parts.push(`at ${offer.address}`)
  }
  return `${parts.join(' ')}.`
}

/** Before the offer: waits for a person when an agent asks. After it: one owner notice per link. */
export async function forkPairingOfferPerson(
  ctx: GateContext,
  offer: Omit<PairingCreateOfferParams, 'callerTerminalHandle' | 'callerAgentMarker'>,
  evidence: PairingCallerEvidence
): Promise<{ minted: (result: PairingCreateOfferResult) => void }> {
  const action = offerAction(offer)
  const detail = offerDetail(offer)
  const verdict = await forkRequirePairingPerson(ctx, action, evidence, detail)
  return {
    minted: (result) => {
      if (result.available) {
        notifyForkPairingGranted(action, verdict, detail)
      }
    }
  }
}

/** Before an approval: waits for a person when an agent asks; the notice names the device. */
export async function forkApproveDevicePerson<T extends { name: string }>(
  ctx: Pick<
    RpcContext,
    'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
  >,
  target: string,
  evidence: PairingCallerEvidence,
  approve: () => T | Promise<T>
): Promise<T> {
  const verdict = await forkRequirePairingPerson(
    ctx,
    'approve-device',
    evidence,
    `Device: ${target}.`
  )
  const result = await approve()
  notifyForkPairingGranted('approve-device', verdict, `Device: ${result.name}.`)
  return result
}

/** BAD-1393: an owner control (FORK.md "Owner-only actions"): waits for a person when an agent asks. */
export async function forkRequireOwnerPerson(
  ctx: GateContext,
  action: OwnerControlAction,
  report: PairingCallerReport,
  detail: string
): Promise<void> {
  await forkRequirePairingPerson(
    ctx,
    action,
    { agentMarker: report.callerAgentMarker, terminalHandle: report.callerTerminalHandle },
    detail
  )
}
