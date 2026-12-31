// BAD-2329 (FORK.md): `orca worktree rm` names the automations still pointing at the workspace and goes
// on; it never pauses one.
import {
  automationLeftNames,
  automationsLeftBy,
  type AutomationLeft
} from '#shared/fork/automations-left'
import type { RuntimeClient } from '../runtime/client'

/** Read before the removal, which can stop this terminal. A host that cannot say never blocks it. */
export async function forkAutomationsLeftByWorkspace(
  client: RuntimeClient,
  workspaceId: string
): Promise<AutomationLeft[]> {
  try {
    const listed = await client.call('automation.list', undefined, { timeoutMs: 10_000 })
    return automationsLeftBy(listed.result, { workspaceIds: [workspaceId] })
  } catch {
    return []
  }
}

/** The JSON reply's extra field; absent when none is left. */
export function forkWithAutomationsLeft<R extends { result: object }>(
  response: R,
  left: readonly AutomationLeft[]
): R {
  return left.length > 0
    ? { ...response, result: { ...response.result, automationsLeft: left } }
    : response
}

export function forkPrintAutomationsLeft(
  left: readonly AutomationLeft[],
  json: boolean,
  serverFlag?: string
): void {
  if (json || left.length === 0) {
    return
  }
  const { names, more } = automationLeftNames(left)
  const server = serverFlag ? ` ${serverFlag}` : ''
  console.error(
    `warning: automations still point at this workspace: ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  )
  for (const { id } of left.slice(0, names.length)) {
    console.error(`  pause: orca automations edit ${id} --disabled${server}`)
  }
  console.error(
    `  or point one at another workspace: orca automations edit <id> --workspace <selector>${server}`
  )
}
