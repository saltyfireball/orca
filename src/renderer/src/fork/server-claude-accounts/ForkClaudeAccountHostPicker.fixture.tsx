import { defineFixture } from '../../component-fixtures/component-fixture'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ForkClaudeAccountHostPicker } from './ForkClaudeAccountHostPicker'

const server = (id: string, name: string) =>
  ({
    id,
    name,
    endpoints: [],
    createdAt: 1,
    updatedAt: 1
  }) as unknown as PublicKnownRuntimeEnvironment

export const onServer = defineFixture({
  width: 640,
  store: { runtimeEnvironments: [server('env-1', 'build-box'), server('env-2', 'lab-box')] },
  render: () => (
    <ForkClaudeAccountHostPicker owner={{ kind: 'environment', environmentId: 'env-1' }} />
  )
})
