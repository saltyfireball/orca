// BAD-2229: the artifact list a phone gets names the computer's Blackfish share host, and nothing
// more than before with any other provider. Through the real RPC and artifact controller.
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { ARTIFACT_METHODS } from '../../runtime/rpc/methods/artifacts/artifacts'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'

afterEach(() => installForkStablyCloudSource(() => undefined))

it.each([
  [
    { forkCloudProvider: 'blackfish', forkCloudDomain: 'example.test' },
    'https://share.example.test'
  ],
  [
    {
      forkCloudProvider: 'blackfish',
      forkCloudDomain: 'example.test',
      forkCloudShareUrl: 'https://pages.example.test'
    },
    'https://pages.example.test'
  ],
  [{ forkCloudProvider: 'orca', forkCloudDomain: 'example.test' }, undefined]
])('names the share host with %o', async (settings, shareOrigin) => {
  installForkStablyCloudSource(() => settings)
  const runtime = new OrcaRuntimeService()
  const { artifacts } = runtime.parts.commands
  vi.spyOn(artifacts, 'availableOnMobile').mockReturnValue(true)
  vi.spyOn(artifacts, 'list').mockResolvedValue({ status: 'ok', value: { artifacts: [] } })
  const reply = await new RpcDispatcher({ runtime, methods: ARTIFACT_METHODS }).dispatch(
    { id: 'phone-1', method: 'artifacts.mobileList', params: {}, authToken: 'token' },
    { clientKind: 'mobile', clientId: 'phone' }
  )
  expect(reply).toMatchObject({ ok: true })
  expect(JSON.parse(JSON.stringify(reply))).toHaveProperty('result', {
    status: 'ok',
    value: { artifacts: [], ...(shareOrigin ? { shareOrigin } : {}) }
  })
})
