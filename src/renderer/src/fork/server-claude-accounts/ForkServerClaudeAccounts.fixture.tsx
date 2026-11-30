import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ForkServerClaudeAccounts } from './ForkServerClaudeAccounts'

const server = (id: string, name: string) =>
  ({
    id,
    name,
    endpoints: [],
    createdAt: 1,
    updatedAt: 1
  }) as unknown as PublicKnownRuntimeEnvironment

const account = (id: string, email: string) => ({
  id,
  email,
  authMethod: 'subscription-oauth' as const,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

/** build-box answers with two accounts (B selected); lab-box never answers. */
export const servers = defineFixture({
  width: 420,
  store: { runtimeEnvironments: [server('env-1', 'build-box'), server('env-2', 'lab-box')] },
  setup: () => {
    window.api.runtimeEnvironments.subscribe = (async (
      args: { selector: string },
      handlers: { onResponse: (response: unknown) => void; onError: (e: Error) => void }
    ) => {
      // A reply arrives after subscribe returns, as over the wire.
      await Promise.resolve()
      if (args.selector !== 'env-1') {
        handlers.onError(new Error('unreachable'))
      } else {
        handlers.onResponse({
          id: 'fixture',
          ok: true,
          result: {
            type: 'ready',
            snapshot: {
              claude: {
                accounts: [account('a', 'a@example.com'), account('b', 'b@example.com')],
                activeAccountId: 'b',
                activeAccountIdsByRuntime: { host: 'b', wsl: {} }
              },
              codex: { accounts: [], activeAccountId: null },
              rateLimits: createEmptyRateLimitState()
            }
          }
        })
      }
      return { unsubscribe: () => {} }
    }) as never
  },
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger>Claude</DropdownMenuTrigger>
      <DropdownMenuContent className="w-80">
        <ForkServerClaudeAccounts open />
      </DropdownMenuContent>
    </DropdownMenu>
  ),
  interact: async (frame) => {
    frame
      .querySelector<HTMLButtonElement>('button')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 300))
    document
      .querySelector<HTMLElement>('[role="menu"] [aria-haspopup="menu"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    document.querySelector<HTMLElement>('[role="menu"] [aria-haspopup="menu"]')?.focus()
    document
      .querySelector<HTMLElement>('[role="menu"] [aria-haspopup="menu"]')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  }
})
