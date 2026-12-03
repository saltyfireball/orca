// Linear from a token command (BAD-1387, FORK.md "Linear on a host without Orca Cloud"): when this
// host has no saved Linear key or login, the command in forkLinearTokenCommand is run for a Linear
// secret: a personal API key, an OAuth app's client credentials (JSON), or an access token
// (linear-token-command-credential.ts). The secret and any token from it live in memory only:
// never in a file, a log or an error message.
import { forkLinearTokenCommand } from '../../../shared/fork/linear-token-command'
import type { LinearWorkspace } from '../../../shared/linear/workspace-types'
import { runClaudeTokenCommand } from '../claude-token-accounts/claude-token-command'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { createLinearClient } from '../../linear/requests/linear-sdk'
import { workspaceFromLinearData } from '../../linear/accounts/linear-workspace-record'
import {
  forgetLinearAppToken,
  linearAuthorization,
  linearCommandAuth,
  LinearTokenExchangeError,
  parseLinearCommandSecret,
  type LinearCommandAuth,
  type LinearCommandSecret
} from './linear-token-command-credential'

/** The workspace id the command's key answers under; never written to the workspace file. */
export const LINEAR_TOKEN_COMMAND_WORKSPACE_ID = 'token-command'

// A key older than this is read again in the background, so a rotated secret is picked up.
const KEY_REFRESH_MS = 10 * 60_000
// A failing command is not run again for each Linear call.
const FAILURE_RETRY_MS = 60_000

export type LinearTokenCommandConnection = { workspace: LinearWorkspace; auth: LinearCommandAuth }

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
  forgetLinearAppToken()
}

async function viewerWorkspace(auth: LinearCommandAuth): Promise<LinearWorkspace> {
  const me = await createLinearClient(auth).viewer
  const org = await me.organization
  return { ...workspaceFromLinearData(me, org), id: LINEAR_TOKEN_COMMAND_WORKSPACE_ID }
}

// `renew`: Linear refused the token held for client credentials, so they are exchanged again.
async function connect(
  secret: LinearCommandSecret,
  renew: boolean
): Promise<LinearTokenCommandConnection> {
  const auth = await linearCommandAuth(secret, { renew })
  try {
    return { auth, workspace: await viewerWorkspace(auth) }
  } catch (error) {
    if (secret.kind !== 'app' || renew) {
      throw error
    }
    // A held app token Linear no longer takes (revoked): one fresh exchange.
    const renewed = await linearCommandAuth(secret, { renew: true })
    return { auth: renewed, workspace: await viewerWorkspace(renewed) }
  }
}

async function readAnswer(command: string, renew: boolean): Promise<Answer | null> {
  const ran = await runClaudeTokenCommand(command, await resolveLoginShellEnvironment(), {
    allowJsonObject: true
  })
  if (!ran.ok) {
    console.warn(`[linear] forkLinearTokenCommand gave no key: ${ran.message}`)
    return null
  }
  const parsed = parseLinearCommandSecret(ran.value)
  if (!parsed.ok) {
    console.warn(`[linear] forkLinearTokenCommand gave no key: ${parsed.reason}`)
    return null
  }
  try {
    const connection = await connect(parsed.secret, renew)
    return { command, ...connection, at: Date.now() }
  } catch (error) {
    // The token exchange's own errors name no value; the SDK's may quote the request, so only
    // that Linear refused is told.
    console.warn(
      error instanceof LinearTokenExchangeError
        ? `[linear] forkLinearTokenCommand: ${error.message}`
        : '[linear] Linear refused what forkLinearTokenCommand printed, or could not be reached'
    )
    return null
  }
}

function refresh(command: string, renew = false): Promise<Answer | null> {
  if (pending?.command === command) {
    return pending.promise
  }
  const promise = readAnswer(command, renew).then((result) => {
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

/**
 * The Linear workspace and auth the saved command gives now; null when unset or failing. `fresh`:
 * Linear refused what is held, so the command runs again and client credentials are exchanged anew.
 */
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
    return { workspace: answer.workspace, auth: answer.auth }
  }
  if (!options.fresh && failure?.command === command && now - failure.at < FAILURE_RETRY_MS) {
    return null
  }
  const result = await refresh(command, options.fresh === true)
  return result ? { workspace: result.workspace, auth: result.auth } : null
}

/**
 * The credential for the command's workspace: an API key, or an OAuth access token, so the SDK
 * sends `Authorization: KEY` or `Authorization: Bearer TOKEN`. A refused one runs the command once
 * more (and renews an app token), and the call is retried with the new Authorization value.
 */
export async function linearTokenCommandCredential(): Promise<
  (LinearCommandAuth & { reauthorize: () => Promise<string | null> }) | null
> {
  const connection = await linearTokenCommandConnection()
  if (!connection) {
    return null
  }
  let current = linearAuthorization(connection.auth)
  return {
    ...connection.auth,
    reauthorize: async () => {
      const next = (await linearTokenCommandConnection({ fresh: true }))?.auth
      const authorization = next ? linearAuthorization(next) : null
      if (!authorization || authorization === current) {
        return null
      }
      current = authorization
      return authorization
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
