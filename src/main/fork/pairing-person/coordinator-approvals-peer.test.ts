// BAD-1681: a paired coordinator's carried approvals flag does not replace this host's setting.
// Through upstream's real access rule (workerApprovalAccess), which calls the fork's hook.
import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../runtime/rpc/core'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { workerApprovalAccess } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { withFlatParts } from '../flat-runtime.test-fixture'

const PERSON_CLIENT = ['orchestration.person-approvals.v1']
const PAIRED: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'desk-1' }

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only `kind` and `coordinatorApprovalsEnabled`.
const peer = (flag?: boolean) =>
  ({
    kind: 'peer',
    ...(flag === undefined ? {} : { coordinatorApprovalsEnabled: flag })
  }) as unknown as RpcContext['orchestrationCaller']

function answer(opts: {
  hostSetting: boolean
  orchestrationCaller?: RpcContext['orchestrationCaller']
  caller?: RpcCallerIdentity
  clientCapabilities?: readonly string[]
  reason?: string
}) {
  return workerApprovalAccess({
    params: { dispatch: 'ctx_1', prompt: 'apr_1', decision: 'allow', reason: opts.reason },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these fields.
    ctx: {
      caller: opts.caller ?? PAIRED,
      clientCapabilities: opts.clientCapabilities ?? PERSON_CLIENT,
      clientKind: 'runtime',
      orchestrationCaller: opts.orchestrationCaller,
      runtime: withFlatParts({ coordinatorApprovalsEnabled: () => opts.hostSetting })
    } as unknown as RpcContext,
    caller: undefined
  })
}

describe('a paired coordinator approvals flag (BAD-1681)', () => {
  it('leaves the prompt for a person when this host is off and the peer says it is on', () => {
    expect(() =>
      answer({ hostSetting: false, orchestrationCaller: peer(true), reason: 'Looks fine.' })
    ).toThrow(/Only a person can allow apr_1/)
  })

  it("lets a paired coordinator's agent allow with a reason when both are on", () => {
    expect(
      answer({ hostSetting: true, orchestrationCaller: peer(true), reason: 'Looks fine.' })
    ).toEqual({ answeredBy: 'coordinator', reason: 'Looks fine.' })
  })

  it('refuses a paired coordinator whose own setting is off or that sends no flag', () => {
    for (const flag of [false, undefined]) {
      expect(() =>
        answer({ hostSetting: true, orchestrationCaller: peer(flag), reason: 'Looks fine.' })
      ).toThrow(/Only a person can allow apr_1/)
    }
  })

  it("keeps this host's own agents on this host's setting", () => {
    const agent: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'desk-1', agent: true }
    expect(answer({ hostSetting: true, caller: agent, reason: 'Fine.' })).toEqual({
      answeredBy: 'coordinator',
      reason: 'Fine.'
    })
    expect(() => answer({ hostSetting: false, caller: agent, reason: 'Fine.' })).toThrow(
      /Only a person can allow apr_1/
    )
  })

  it("keeps a person's answer from a paired window with every setting off", () => {
    expect(answer({ hostSetting: false })).toEqual({ answeredBy: 'person', reason: null })
  })
})
