// BAD-1781: a paired client is read as a person only when it proves it is one (a phone's pairing,
// or a window that declares the person-approvals claim). One that leaves every claim out is an agent,
// so its cookie import waits for the page approval like the orca CLI's.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import { pairedRuntimeConnectionFromOffer } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../../../shared/remote-runtime/pairing/pairing'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeRequestConnection } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { DESKTOP_RPC_CALLER } from '../../callers/rpc-caller-identity'
import { RpcDispatcher } from '../../dispatcher'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { BROWSER_PROFILE_METHODS } from './browser-profile-rpc-methods'

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpdir(),
    getVersion: () => '0.0.0-test',
    isPackaged: false
  },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-callers-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

function makeRuntime() {
  const store = createSqliteTestStore(Store, {
    dataFile: join(directory, 'state.json')
  })
  const runtime = new OrcaRuntimeService(store)
  const imports = vi
    .spyOn(runtime, 'browserProfileImportFromBrowser')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads only that the import ran.
    .mockResolvedValue({ ok: true } as never)
  const refreshes = vi
    .spyOn(runtime, 'browserProfileRefreshCookies')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads only that the refresh ran.
    .mockResolvedValue({ ok: true } as never)
  return { runtime, imports, refreshes }
}

type Call = (method: string, params: unknown) => Promise<{ ok: boolean }>

const WHOLE_PROFILE = { profileId: 'work', browserFamily: 'chrome' }
const SITES = {
  profileId: 'work',
  browserFamily: 'chrome',
  sites: ['example.test']
}
const REFRESH = { profileId: 'work' }

/** What each cookie door does for this caller: the whole-profile import refused or run, and
 *  whether the site import and refresh reach the profile with the page approval flag. */
async function cookieDoors(
  call: Call,
  spies: ReturnType<typeof makeRuntime>
): Promise<{
  wholeProfile: 'refused' | 'imported'
  siteApproval: unknown
  refreshApproval: unknown
}> {
  spies.imports.mockClear()
  spies.refreshes.mockClear()
  const whole = await call('browser.profileImportFromBrowser', WHOLE_PROFILE)
  const wholeProfile = whole.ok ? 'imported' : 'refused'
  if (!whole.ok) {
    expect(spies.imports).not.toHaveBeenCalled()
  }
  spies.imports.mockClear()
  await expect(call('browser.profileImportSitesFromBrowser', SITES)).resolves.toMatchObject({
    ok: true
  })
  await expect(call('browser.profileRefreshCookies', REFRESH)).resolves.toMatchObject({ ok: true })
  return {
    wholeProfile,
    siteApproval: spies.imports.mock.calls[0]?.[0]?.agentApproval,
    refreshApproval: spies.refreshes.mock.calls[0]?.[0]?.agentApproval
  }
}

const AGENT = {
  wholeProfile: 'refused',
  siteApproval: true,
  refreshApproval: true
}
const PERSON = {
  wholeProfile: 'imported',
  siteApproval: undefined,
  refreshApproval: undefined
}

it('reads a paired socket by its claims: the CLI and a client with no claim are agents, windows are people', async () => {
  const spies = makeRuntime()
  const server = new OrcaRuntimeRpcServer({
    runtime: spies.runtime,
    userDataPath: directory,
    enableWebSocket: true,
    wsPort: 0,
    methods: BROWSER_PROFILE_METHODS
  })
  await server.start()
  const connections: RemoteRuntimeRequestConnection[] = []
  try {
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      name: 'Paired computer'
    })
    const pairing = offer.available && parsePairingCode(offer.pairingUrl)
    if (!pairing) {
      throw new Error('Test pairing unavailable')
    }
    const connection = pairedRuntimeConnectionFromOffer(pairing)
    const over = (capabilities: readonly RuntimeCapability[]): Call => {
      const client = new RemoteRuntimeRequestConnection(connection, capabilities)
      connections.push(client)
      return (method, params) => client.request(method, params, 5_000)
    }
    // The orca CLI on the paired computer says it is the CLI.
    await expect(cookieDoors(over([CLI_AGENT_CALLER_CLIENT_CAPABILITY]), spies)).resolves.toEqual(
      AGENT
    )
    // A script holding the same pairing that leaves every claim out gains nothing by it.
    await expect(cookieDoors(over([]), spies)).resolves.toEqual(AGENT)
    // A client that says it is both is still the CLI.
    await expect(
      cookieDoors(
        over([...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES, CLI_AGENT_CALLER_CLIENT_CAPABILITY]),
        spies
      )
    ).resolves.toEqual(AGENT)
    // The person's paired desktop window and browser client say they are a person's window.
    await expect(
      cookieDoors(over(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES), spies)
    ).resolves.toEqual(PERSON)
    await expect(cookieDoors(over(WEB_RUNTIME_CLIENT_CAPABILITIES), spies)).resolves.toEqual(PERSON)
  } finally {
    for (const client of connections) {
      client.close()
    }
    await server.stop()
  }
})

it("reads this computer's window as the person and its runtime socket as the CLI; a phone has no cookie door", async () => {
  const spies = makeRuntime()
  const dispatcher = new RpcDispatcher({
    runtime: spies.runtime,
    methods: BROWSER_PROFILE_METHODS
  })
  const call =
    (options: Parameters<RpcDispatcher['dispatch']>[1]): Call =>
    (method, params) =>
      dispatcher.dispatch({ id: method, authToken: 'test', method, params }, options)
  await expect(cookieDoors(call({ caller: DESKTOP_RPC_CALLER }), spies)).resolves.toEqual(PERSON)
  await expect(cookieDoors(call({}), spies)).resolves.toEqual(AGENT)
  // A phone is a person (rpc-caller-identity.test.ts), but its pairing reaches none of these.
  spies.imports.mockClear()
  spies.refreshes.mockClear()
  const phone = call({
    callerScope: { kind: 'mobile' },
    pairedDeviceId: 'phone-1',
    clientKind: 'mobile'
  })
  for (const [method, params] of [
    ['browser.profileImportFromBrowser', WHOLE_PROFILE],
    ['browser.profileImportSitesFromBrowser', SITES],
    ['browser.profileRefreshCookies', REFRESH]
  ] as const) {
    await expect(phone(method, params)).resolves.toMatchObject({
      ok: false,
      error: {
        message: `Method '${method}' is not available to mobile clients`
      }
    })
  }
  expect(spies.imports).not.toHaveBeenCalled()
  expect(spies.refreshes).not.toHaveBeenCalled()
})
