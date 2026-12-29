// FORK.md "Background Codex work runs on the default tier" (BAD-2193): `service_tier = "priority"` in
// the owner's Codex config also set the tier, and the price, of every worker and automation. Work no
// person is waiting on starts at the default tier; a tier picked in Orca is kept, and a person's own
// chat still follows the config.
import { AsyncLocalStorage } from 'node:async_hooks'
import { currentForkMcpLaunchScope } from '../mcp-profiles/mcp-launch-scope'

const DEFAULT_TIER = 'default'

type Options = Readonly<Record<string, string>>

/** `options` with the default tier named, unless they already hold a pick (`fastMode` is the older one). */
export function forkDefaultCodexTier<O extends Options | undefined>(
  agent: string,
  options: O
): O | Options {
  return agent !== 'codex' || options?.serviceTier !== undefined || options?.fastMode !== undefined
    ? options
    : { ...options, serviceTier: DEFAULT_TIER }
}

/** Its own scope, not the MCP one, whose kind would also change which servers a bot's run loads. */
const automationRun = new AsyncLocalStorage<{ ended: boolean }>()

/** Runs an automation's launch, in a chat or a terminal, as background work until it settles. */
export async function forkAsAutomationRun<T>(launch: () => Promise<T>): Promise<T> {
  const run = { ended: false }
  try {
    return await automationRun.run(run, launch)
  } finally {
    run.ended = true
  }
}

/** A worker's start or an automation's run, chat or terminal. */
export function forkInBackgroundLaunch(): boolean {
  const kind = currentForkMcpLaunchScope()?.kind
  return kind === 'worker' || kind === 'background' || automationRun.getStore()?.ended === false
}

/** Chat creation, last: `options` already hold what the launch and the owner's Settings picked. */
export function forkBackgroundCodexChat<P extends { agent: string; options?: Options }>(
  params: P
): P {
  if (!forkInBackgroundLaunch()) {
    return params
  }
  const options = forkDefaultCodexTier(params.agent, params.options)
  return options === params.options ? params : { ...params, options }
}

/** A bot's background chat (an automation's run) has no launch scope; its start says so itself. */
export function forkBotChatTier(
  agent: string,
  options: Record<string, string>,
  background: boolean
): Options {
  return background ? forkDefaultCodexTier(agent, options) : options
}

/** The tier a thread opens at. Only the default is named there: a picked one is checked against the
 *  model's own list, which the first turn does. */
export function forkOpenedCodexTier(options: Options | undefined): { serviceTier?: string } {
  return options?.serviceTier === DEFAULT_TIER ? { serviceTier: DEFAULT_TIER } : {}
}

/** Runs `open` with the tier, and once more without it for a Codex that refuses the value. */
export async function forkOpenWithCodexTier<T>(
  tier: string | undefined,
  open: (tier: { serviceTier?: string }) => Promise<T>
): Promise<T> {
  if (tier === undefined) {
    return open({})
  }
  try {
    return await open({ serviceTier: tier })
  } catch (error) {
    if (error instanceof Error && /service_?\s?tier/iu.test(error.message)) {
      return open({})
    }
    throw error
  }
}
