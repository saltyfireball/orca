// BAD-1781: a paired caller is a person only when it proves it is one; leaving a claim out never
// gains rights. The cookie doors and by-hand holds read this through the real dispatcher in their own tests.
import { expect, it } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import {
  DESKTOP_RPC_CALLER,
  isAgentRpcCaller,
  resolveRpcCallerIdentity
} from './rpc-caller-identity'

const device = (clientKind: 'mobile' | 'runtime', clientCapabilities?: readonly string[]) =>
  resolveRpcCallerIdentity({
    pairedDeviceId: 'device-1',
    clientKind,
    clientCapabilities
  })

it('reads the orca CLI over a pairing as an agent', () => {
  const cli = device(
    'runtime',
    remoteRuntimeClientCapabilities([CLI_AGENT_CALLER_CLIENT_CAPABILITY])
  )
  expect(cli).toEqual({
    kind: 'paired-device',
    deviceId: 'device-1',
    agent: true
  })
  expect(isAgentRpcCaller(cli)).toBe(true)
})

it('reads a paired client that sends no claim as an agent', () => {
  for (const capabilities of [undefined, [], remoteRuntimeClientCapabilities()]) {
    const caller = device('runtime', capabilities)
    expect(caller).toEqual({
      kind: 'paired-device',
      deviceId: 'device-1',
      agent: true
    })
    expect(isAgentRpcCaller(caller)).toBe(true)
  }
})

it("reads the person's paired desktop window and browser client as a person", () => {
  for (const capabilities of [
    remoteRuntimeClientCapabilities(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES),
    WEB_RUNTIME_CLIENT_CAPABILITIES,
    [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
  ]) {
    const caller = device('runtime', capabilities)
    expect(caller).toEqual({ kind: 'paired-device', deviceId: 'device-1' })
    expect(isAgentRpcCaller(caller)).toBe(false)
  }
})

it("reads a phone's pairing as a person by the host's device scope, unless it claims the CLI", () => {
  expect(isAgentRpcCaller(device('mobile', []))).toBe(false)
  expect(isAgentRpcCaller(device('mobile', undefined))).toBe(false)
  expect(isAgentRpcCaller(device('mobile', [CLI_AGENT_CALLER_CLIENT_CAPABILITY]))).toBe(true)
})

it('keeps the CLI claim over a window claim', () => {
  const both = device('runtime', [
    ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
    CLI_AGENT_CALLER_CLIENT_CAPABILITY
  ])
  expect(isAgentRpcCaller(both)).toBe(true)
})

it('keeps an explicit transport identity and reads the bare runtime socket as the local CLI', () => {
  expect(resolveRpcCallerIdentity({ caller: DESKTOP_RPC_CALLER })).toBe(DESKTOP_RPC_CALLER)
  expect(resolveRpcCallerIdentity({})).toEqual({ kind: 'local-cli' })
  expect(resolveRpcCallerIdentity({ clientKind: 'runtime' })).toBeUndefined()
})
