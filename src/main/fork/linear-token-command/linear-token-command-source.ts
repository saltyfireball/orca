// Linear from a token command (BAD-1387, FORK.md "Linear on a host without Orca Cloud"): when this
// host has no saved Linear key or login, the command in forkLinearTokenCommand is run for an API
// key. The key lives in this module's memory only: never in a file, a log or an error message.
import { forkLinearTokenCommand } from '../../../shared/fork/linear-token-command'
import type { LinearWorkspace } from '../../../shared/linear/workspace-types'
import { runClaudeTokenCommand } from '../claude-token-accounts/claude-token-command'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { createLinearClient } from '../../linear/requests/linear-sdk'
import { workspaceFromLinearData } from '../../linear/accounts/linear-workspace-record'

/** The workspace id the command's key answers under; never written to the workspace file. */
export const LINEAR_TOKEN_COMMAND_WORKSPACE_ID = 'token-command'

// A key older than this is read again in the background, so a rotated secret is picked up.
const KEY_REFRESH_MS = 10 * 60_000
// A failing command is not run again for each Linear call.
const FAILURE_RETRY_MS = 60_000

export type LinearTokenCommandConnection = { workspace: LinearWorkspace; apiKey: string }

type Answer = LinearTokenCommandConnection & { command: string; at: number }

let readSettings: () => unknown = () => undefined
let answer: Answer | null = null
let failure: { command: string; at: number } | null = null
let pending: { command: string; promise: Promise<Answer | null> } | null = null

export function installForkLinearTokenCommandSource(getSettings: () => unknown): void {
  readSettings = getSettings
}

/** Drops the key in memory, so the next call runs the command again. */
export function forgetLinearTokenCommandKey(): void {
  answer = null
  failure = null
}

async function readAnswer(command: string): Promise<Answer | null> {
  const ran = await runClaudeTokenCommand(command, await resolveLoginShellEnvironment())
  if (!ran.ok) {
    console.warn(`[linear] forkLinearTokenCommand gave no key: ${ran.message}`)
    return null
  }
  try {
    const me = await createLinearClient({ apiKey: ran.value }).viewer
    const org = await me.organization
    const workspace = {
      ...workspaceFromLinearData(me, org),
      id: LINEAR_TOKEN_COMMAND_WORKSPACE_ID
    }
    return { command, apiKey: ran.value, workspace, at: Date.now() }
  } catch {
    // The provider's error may quote the request, so only that it failed is told.
    console.warn(
      '[linear] Linear refused the key forkLinearTokenCommand printed, or could not be reached'
    )
    return null
  }
}

function refresh(command: string): Promise<Answer | null> {
  if (pending?.command === command) {
    return pending.promise
  }
  const promise = readAnswer(command).then((result) => {
    if (pending?.promise === promise) {
      pending = null
    }
    // The setting may have changed while the command ran; that answer is for the old one.
    if (forkLinearTokenCommand(readSettings()) !== command) {
      return null
    }
    answer = result
    failure = result ? null : { command, at: Date.now() }
    return result
  })
  pending = { command, promise }
  return promise
}

/** The Linear workspace and key the saved command gives now; null when unset or failing. */
export async function linearTokenCommandConnection(
  options: { fresh?: boolean } = {}
): Promise<LinearTokenCommandConnection | null> {
  const command = forkLinearTokenCommand(readSettings())
  if (!command) {
    forgetLinearTokenCommandKey()
    return null
  }
  const now = Date.now()
  if (!options.fresh && answer?.command === command) {
    if (now - answer.at >= KEY_REFRESH_MS) {
      void refresh(command)
    }
    return { workspace: answer.workspace, apiKey: answer.apiKey }
  }
  if (!options.fresh && failure?.command === command && now - failure.at < FAILURE_RETRY_MS) {
    return null
  }
  const result = await refresh(command)
  return result ? { workspace: result.workspace, apiKey: result.apiKey } : null
}

/** The credential for the command's workspace; a refused key runs the command once more. */
export async function linearTokenCommandCredential(): Promise<{
  apiKey: string
  reauthorize: () => Promise<string | null>
} | null> {
  const connection = await linearTokenCommandConnection()
  if (!connection) {
    return null
  }
  let current = connection.apiKey
  return {
    apiKey: current,
    reauthorize: async () => {
      const next = (await linearTokenCommandConnection({ fresh: true }))?.apiKey
      if (!next || next === current) {
        return null
      }
      current = next
      return next
    }
  }
}

/** The saved workspaces, or with none saved, the command's workspace when it gives one. */
export async function withLinearTokenCommandWorkspace(
  saved: LinearWorkspace[]
): Promise<LinearWorkspace[]> {
  if (saved.length > 0) {
    return saved
  }
  const connection = await linearTokenCommandConnection()
  return connection ? [connection.workspace] : []
}
