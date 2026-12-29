// Fork BAD-2221: Allow or Deny on a terminal agent's card answers only the request the card was drawn for.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  parseApprovalFromStatus,
  type ChatApproval
} from '#shared/native-chat/input/native-chat-interactive-prompt'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../../agent-hooks/server/testing/server.test-fixtures'
import { createPtyWriteInput } from '../../ipc/pty/delivery/write-input'
import type { PtyWindowHolderRegistry } from '../../ipc/pty/delivery/pty-window-holder'
import { ptyOwnership } from '../../providers/pty/ownership-state'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../providers/pty/registry'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../../runtime/rpc/methods/terminal/terminal-send-method'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let root: string
let hooks: AgentHookServer
let db: ReturnType<typeof createDatabase>
const localProvider = getLocalPtyProvider()

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-terminal-approval-'))
  hooks = new AgentHookServer()
  await hooks.start({ env: 'production', userDataPath: root })
  db = createDatabase('orca-terminal-approval-db-')
})

afterEach(() => {
  hooks.stop()
  db.close()
  ptyOwnership.clear()
  setLocalPtyProvider(localProvider)
  for (const directory of [root, ...temporaryDirectories.splice(0)]) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function hook(payload: Record<string, unknown>): Promise<void> {
  const body = buildBody(
    { session_id: SESSION, ...payload },
    { paneKey: PANE_KEY, tabId: TAB_ID, worktreeId: WORKTREE_ID }
  )
  expect((await postHookEvent(hooks, body)).status).toBe(204)
}

const call = (id: string, command: string) => ({
  tool_name: 'Bash',
  tool_input: { command },
  tool_use_id: id
})

/** Claude opens a request, and the card a client draws for it. */
async function ask(id: string, command: string): Promise<ChatApproval> {
  await hook({ hook_event_name: 'PreToolUse', ...call(id, command) })
  await hook({
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command }
  })
  return card()!
}

const settle = (id: string, command: string) =>
  hook({ hook_event_name: 'PostToolUse', ...call(id, command), tool_response: {} })

const card = () =>
  parseApprovalFromStatus(hooks.getStatusSnapshotForPane(PANE_KEY)[0]?.interactivePrompt, 'claude')

async function claudePane() {
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    getAgentStatusSnapshotForPane: (paneKey) => hooks.getStatusSnapshotForPane(paneKey)
  })
  const rpc = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
  const phone = async (approval: ChatApproval | null, choice: number, text?: string) => {
    const response = await rpc.dispatch({
      id: 'send',
      authToken: 'token',
      method: 'terminal.send',
      params: {
        terminal: TERMINAL_HANDLE,
        text: text ?? approval!.options[choice].send,
        enter: false,
        requireWriteSettlement: true,
        ...(approval ? { requireApproval: approval.requestId } : {})
      }
    })
    expect(response).toMatchObject({ ok: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.send answers with its send result, and the line above proves it succeeded.
    return (response as unknown as { result: { send: { accepted: boolean } } }).result.send.accepted
  }
  const deskWrites: string[] = []
  ptyOwnership.set(PTY_ID, LOCAL_EXECUTION_HOST_ID)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the write path calls only these provider methods.
  setLocalPtyProvider({
    hasPty: () => true,
    writeWithSettlement: (_id: string, data: string) => {
      deskWrites.push(data)
      return { outcome: 'accepted' }
    }
  } as unknown as IPtyProvider)
  const { writePtyInputAccepted } = createPtyWriteInput({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only an unavailable write reads the holders.
    ptyWindowHolders: {} as PtyWindowHolderRegistry,
    runtime
  })
  const desktop = (approval: ChatApproval, choice: number) =>
    writePtyInputAccepted({
      id: PTY_ID,
      data: approval.options[choice].send,
      inputKind: 'driving',
      requireWriteSettlement: true,
      requireApproval: approval.requestId
    })
  const written = () => [...write.mock.calls.map((args: unknown[]) => args[1]), ...deskWrites]
  return { phone, desktop, written }
}

it.each(['another command', 'the same command'])(
  'refuses an answer to a settled request while %s waits, and takes the answer to that one',
  async (which) => {
    const pane = await claudePane()
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
    const first = await ask('toolu_1', 'rm -rf build')
    await settle('toolu_1', 'rm -rf build')
    const second = await ask('toolu_2', which === 'the same command' ? 'rm -rf build' : 'ls /')

    expect(await pane.phone(first, 0)).toBe(false)
    expect(await pane.phone(first, 1)).toBe(false)
    expect(await pane.desktop(first, 0)).toBe(false)
    expect(pane.written()).toEqual([])
    expect(card()).toEqual(second)

    expect(await pane.phone(second, 0)).toBe(true)
    expect(await pane.desktop(second, 1)).toBe(true)
    expect(pane.written()).toEqual(['1', '\x1b'])
  }
)

it('tells apart two open requests Claude gave no id', async () => {
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  const request = {
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: 'ls /' }
  }
  await hook(request)
  const first = card()!
  await hook(request)
  expect(first.requestId).toBeTruthy()
  expect(card()!.requestId).not.toBe(first.requestId)
})

it('refuses an answer once nothing waits, and writes one that names no request as before', async () => {
  const pane = await claudePane()
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' })
  const first = await ask('toolu_1', 'rm -rf build')
  await settle('toolu_1', 'rm -rf build')
  expect(await pane.phone(first, 0)).toBe(false)
  // An older phone app sends the key alone.
  expect(await pane.phone(null, 0, '1')).toBe(true)
  expect(pane.written()).toEqual(['1'])
})
