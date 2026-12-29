import { expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../../dispatcher'
import { BOT_METHODS } from '../../bots'

const paired = { clientKind: 'runtime', pairedDeviceId: 'device-1' } as const

it.each([
  ['the local CLI', { caller: LOCAL_CLI_RPC_CALLER }, false],
  [
    'the CLI over a pairing',
    { ...paired, clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY] },
    false
  ],
  ['a desktop window', { caller: DESKTOP_RPC_CALLER }, true],
  // Fork (BAD-1781): a paired client is a person only when it claims to be one, as the desktop does.
  ['a paired client that claims nothing', paired, false],
  [
    'a paired desktop',
    { ...paired, clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES },
    true
  ],
  ['a phone', { ...paired, clientKind: 'mobile' }, true]
] as const)('bots.delete from %s', async (_caller, transport, allowed) => {
  const runtime = new OrcaRuntimeService(null)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([])
  const remove = vi.spyOn(runtime.parts.bots.records, 'delete').mockResolvedValue({ deleted: true })
  const response = await new RpcDispatcher({ runtime, methods: BOT_METHODS }).dispatch(
    { id: 'r1', authToken: 't', method: 'bots.delete', params: { botId: 'bot-1' } },
    transport
  )
  expect(response.ok).toBe(allowed)
  expect(remove).toHaveBeenCalledTimes(allowed ? 1 : 0)
})
