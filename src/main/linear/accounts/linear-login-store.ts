import { inCredentialFileOrder } from '../../credentials/credential-file-io'
// The person's own Linear login that Connect Linear hands this Mac (read,write, refreshed here with
// the app's client id alone). An API key saved for the same workspace always comes first.
import { readFile, unlink } from 'node:fs/promises'
import {
  readStoredCredentialToken,
  writeEncryptedCredential
} from '../../credentials/integration-credential-file'
import {
  ConnectLoginSchema,
  type ConnectLogin
} from '../../../../cloud/packages/connector-contract/src/connect-login-seal'
import { ensureWorkspaceTokenDir, getWorkspaceLoginPath } from './linear-credential-paths'
import {
  getWorkspaceFile,
  inWorkspaceRegistryOrder,
  workspaceLoginFileCache
} from './linear-workspace-registry'
import type { ConnectorConnectRedeem } from '../../../../cloud/packages/connector-contract/src/connect-messages'
import { ensureOrcaUserDir } from '../../credentials/orca-user-directory'
import { onSaveUnsavedSignIns, warnUnsavedSignIn } from '../../credentials/unsaved-sign-ins'

export type LinearLogin = ConnectLogin

// Fork (BAD-2319): each refresh ends the saved refresh token, so a renewed login whose save fails is
// used from here and saved by a later read or at quit. `spent`: every refresh token it follows.
type UnsavedLogin = { login: LinearLogin; spent: readonly string[] }
const unsavedLogins = new Map<string, UnsavedLogin>()

/** The unsaved login that stands for the one on disk; a disconnect or a new sign-in ends it. */
function unsavedOver(
  workspaceId: string,
  savedRefreshToken: string | undefined
): UnsavedLogin | undefined {
  const unsaved = unsavedLogins.get(workspaceId)
  return unsaved && savedRefreshToken !== undefined && unsaved.spent.includes(savedRefreshToken)
    ? unsaved
    : undefined
}

async function standingRefreshToken(workspaceId: string): Promise<string | undefined> {
  const saved = await refreshTokenOnDisk(workspaceId)
  return unsavedOver(workspaceId, saved)?.login.refreshToken ?? saved
}

/** Saves a renewed login over the one it was renewed from; a failed save keeps it in memory. */
export async function saveRenewedLogin(
  workspaceId: string,
  login: LinearLogin,
  renewedFrom: string
): Promise<void> {
  const earlier = unsavedLogins.get(workspaceId)
  const pending = {
    login,
    spent:
      earlier?.login.refreshToken === renewedFrom ? [...earlier.spent, renewedFrom] : [renewedFrom]
  }
  unsavedLogins.set(workspaceId, pending)
  await saveUnsavedLogin(workspaceId, pending)
}

async function saveUnsavedLogin(workspaceId: string, pending: UnsavedLogin): Promise<void> {
  try {
    // Writes only over the login it renewed: a disconnect or a new sign-in since then stands.
    await saveWorkspaceLogin(workspaceId, pending.login, pending.login.refreshToken)
    if (unsavedLogins.get(workspaceId) === pending) {
      unsavedLogins.delete(workspaceId)
    }
  } catch (error) {
    warnUnsavedSignIn('linear', error)
  }
}

onSaveUnsavedSignIns(async () => {
  await Promise.all([...unsavedLogins].map(([id, pending]) => saveUnsavedLogin(id, pending)))
})

async function refreshTokenOnDisk(workspaceId: string): Promise<string | undefined> {
  try {
    const raw = await readFile(getWorkspaceLoginPath(workspaceId))
    const token = await readStoredCredentialToken('Linear', raw)
    return token ? ConnectLoginSchema.parse(JSON.parse(token)).refreshToken : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export async function saveWorkspaceLogin(
  workspaceId: string,
  login: LinearLogin,
  expectedRefreshToken?: string
): Promise<void> {
  return inCredentialFileOrder(`${getWorkspaceLoginPath(workspaceId)}.mutation`, async () => {
    if (
      expectedRefreshToken !== undefined &&
      (await standingRefreshToken(workspaceId)) !== expectedRefreshToken
    ) {
      return
    }
    await ensureOrcaUserDir()
    await ensureWorkspaceTokenDir()
    await writeEncryptedCredential(
      'Linear',
      getWorkspaceLoginPath(workspaceId),
      JSON.stringify(login)
    )
    if (expectedRefreshToken === undefined) {
      unsavedLogins.delete(workspaceId)
    }
    workspaceLoginFileCache.forget(workspaceId)
  })
}

/** The login in use, or null when there is none or it can't be read. */
export async function readWorkspaceLogin(workspaceId: string): Promise<LinearLogin | null> {
  const raw = await workspaceLoginFileCache.read(workspaceId)
  const saved = raw === null ? null : parseLogin(raw)
  const unsaved = unsavedOver(workspaceId, saved?.refreshToken)
  if (!unsaved) {
    return saved
  }
  void saveUnsavedLogin(workspaceId, unsaved)
  return unsaved.login
}

function parseLogin(raw: string): LinearLogin | null {
  try {
    return ConnectLoginSchema.safeParse(JSON.parse(raw)).data ?? null
  } catch {
    return null
  }
}

export async function setWorkspaceLoginError(
  workspaceId: string,
  accessToken: string,
  error: string | undefined
): Promise<void> {
  await workspaceLoginFileCache.setError(
    workspaceId,
    (raw) => {
      const saved = parseLogin(raw)
      const inUse = unsavedOver(workspaceId, saved?.refreshToken)?.login ?? saved
      return inUse?.accessToken === accessToken
    },
    error
  )
}

export async function hasWorkspaceLogin(workspaceId: string): Promise<boolean> {
  return workspaceLoginFileCache.has(workspaceId)
}

export async function clearWorkspaceLogin(
  workspaceId: string,
  expectedRefreshToken?: string
): Promise<void> {
  return inCredentialFileOrder(`${getWorkspaceLoginPath(workspaceId)}.mutation`, async () => {
    if (
      expectedRefreshToken !== undefined &&
      (await standingRefreshToken(workspaceId)) !== expectedRefreshToken
    ) {
      return
    }
    unsavedLogins.delete(workspaceId)
    workspaceLoginFileCache.forget(workspaceId)
    try {
      await unlink(getWorkspaceLoginPath(workspaceId))
    } catch {
      // Nothing saved.
    }
  })
}

/** Keeps the login Connect Linear handed over, for the workspace the person signed in to. */
export async function keepConnectedLinearLogin(
  login: LinearLogin,
  linked: Pick<ConnectorConnectRedeem, 'identity' | 'workspace'>
): Promise<void> {
  const { workspace, identity } = linked
  if (!workspace) {
    return
  }
  await inWorkspaceRegistryOrder(async (upsert) => {
    await saveWorkspaceLogin(workspace.id, login)
    const saved = (await getWorkspaceFile()).workspaces.find((entry) => entry.id === workspace.id)
    // An entry already there still gets a new revision, so open Linear lists read again.
    await upsert(
      saved ?? {
        id: workspace.id,
        organizationId: workspace.id,
        organizationName: workspace.name,
        ...(workspace.urlKey ? { organizationUrlKey: workspace.urlKey } : {}),
        displayName: identity.handle,
        email: identity.email ?? null
      },
      { keepActive: true }
    )
  })
}
