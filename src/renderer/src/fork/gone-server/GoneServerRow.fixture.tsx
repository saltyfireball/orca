import { defineFixture } from '../../component-fixtures/component-fixture'
import { RuntimeServersPageProvider } from '@/components/settings/runtime-environments/runtime-servers-page-context'
import { RuntimeServerList } from '@/components/settings/runtime-environments/server-rows/runtime-server-list'
import type { RuntimeHostDetails } from '@/components/settings/runtime-environments/catalog/runtime-environment-host-details'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'

const SERVER: PublicKnownRuntimeEnvironment = {
  id: 'old-box',
  name: 'old-box',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [
    { id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://127.0.0.1:41000' }
  ],
  preferredEndpointId: 'ws',
  connectionDependency: 'ssh-tunnel',
  orcadDeployment: {
    sshTargetId: 'ssh-old-box',
    sshTargetGeneration: 1,
    localPort: 41_000,
    remotePort: 6768
  }
}

const UNREACHABLE: Record<string, RuntimeHostDetails> = {
  [SERVER.id]: {
    status: 'error',
    runtimeStatus: null,
    compatibility: null,
    error: 'connect ETIMEDOUT 192.0.2.13:22'
  }
}
const nothing = (): void => {}
const nothingLater = async (): Promise<void> => {}

// The status read of a host that says nothing ends only after minutes.
const api = { getStatus: () => new Promise<never>(() => {}) }

async function openMenu(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('button[aria-label^="More actions for"]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 200))
}

const row = {
  width: 720,
  store: { runtimeEnvironments: [SERVER], runtimeEnvironmentCatalogHydrated: true },
  render: () => (
    <div className="min-h-[420px]">
      <RuntimeServersPageProvider>
        <RuntimeServerList
          environments={[SERVER]}
          detailsByEnvironmentId={UNREACHABLE}
          activeRuntimeEnvironmentId={null}
          remoteServerUpdates={new Map()}
          remoteServerUpdatesRunning={false}
          connectingIds={new Set()}
          switchingValue={null}
          disconnectingId={null}
          removingId={null}
          isBusy={false}
          managedCatalog={{
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row only reads the status.
            api: api as never,
            targets: [],
            emptyTargets: [],
            pending: [],
            loadFailed: false,
            resumingId: null,
            reload: nothingLater,
            resume: nothingLater
          }}
          onConnect={nothing}
          onDisconnect={nothing}
          onRemove={nothing}
          onMakeDefault={nothing}
          onCheckForUpdates={nothing}
          onRecheck={nothing}
          rechecking={false}
          onChanged={nothing}
        />
      </RuntimeServersPageProvider>
    </div>
  )
}

export const menu = defineFixture({ ...row, interact: openMenu })

export const confirm = defineFixture({
  ...row,
  interact: async (frame) => {
    await openMenu(frame)
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    items.find((item) => item.textContent?.startsWith('Forget'))?.click()
  }
})
