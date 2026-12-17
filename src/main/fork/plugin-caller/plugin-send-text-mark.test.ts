// BAD-1923: a plugin's terminal.sendText writes to the runtime directly, not through the
// terminal.send RPC method forkWatchAgentTyping wraps, so a line it submitted into a person's pane
// left no agent mark. Through the real host-api binding, the real plugin host services and runtime
// delegate, the real call scope and the real runtime sendTerminal into its pty writer: the pane is
// marked as the plugin's, and a person's press in the plugin's frame clears the mark instead.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { writePtyFromRuntimeController } from '../../ipc/pty/runtime/runtime-pty-write'
import { getBoundPluginHostMethod } from '../../plugins/workers/host-api/plugin-host-method-bindings'
import { bindPluginHostServices } from '../../plugins/workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeDelegate } from '../../plugins/runtime/plugin-runtime-binding'
import { createPluginHostCallScope } from '../../plugins/runtime/plugin-service-host-call'
import type { ValidDiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import {
  forkDropPaneMarksInMemory,
  forkMarkPaneAgentTyped,
  forkPaneAgentTyped
} from '../pairing-person/terminal-agent-typed'

const PLUGIN = { key: 'made-up-publisher.board', name: 'Made-up Board' }
const PTY = 'pty-person'
const WORKTREE = 'wt-person'

type RuntimeInternals = {
  registerPty: (ptyId: string, worktreeId: string) => void
  issuePtyHandle: (pty: unknown) => void
  ptysById: Map<string, unknown>
  handles: Map<string, unknown>
}

let runtime: OrcaRuntimeService
let handle: string
let written: string[]
let pluginsDataDir: string

beforeEach(() => {
  pluginsDataDir = mkdtempSync(join(tmpdir(), 'orca-plugin-send-text-'))
  forkDropPaneMarksInMemory()
  written = []
  runtime = new OrcaRuntimeService()
  // As installPtyRuntimeController does: the runtime's writes go through the pty writer.
  runtime.setPtyController({
    write: (ptyId: string, data: string, inputKind) => {
      written.push(data)
      writePtyFromRuntimeController({}, ptyId, data, inputKind)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'zsh',
    getSize: () => ({ cols: 80, rows: 24 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's pty test harness internals.
  const internals = runtime as unknown as RuntimeInternals
  internals.registerPty(PTY, WORKTREE)
  internals.issuePtyHandle(internals.ptysById.get(PTY))
  handle = [...internals.handles.keys()][0] as string
  // The binding's focused-workspace check, which is not what is tested here.
  vi.spyOn(runtime, 'resolveActiveWorktreeContext').mockResolvedValue({
    worktreeId: WORKTREE,
    path: '/work/person',
    branch: 'main',
    displayName: 'person'
  } as never)
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue({
    terminals: [{ handle, title: 'zsh' }]
  } as never)
})

afterEach(() => {
  vi.restoreAllMocks()
  forkDropPaneMarksInMemory()
  rmSync(pluginsDataDir, { recursive: true, force: true })
})

async function pluginSendsText(
  params: { text: string; enter: boolean },
  caller?: { forkPersonPress: true }
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scope reads only these plugin fields.
  const admitted = {
    pluginKey: PLUGIN.key,
    rootDir: '/plugins/board',
    manifest: { name: PLUGIN.name }
  } as unknown as ValidDiscoveredPlugin
  const services = bindPluginHostServices({
    delegate: pluginRuntimeDelegate(runtime, () => []),
    pluginsDataDir
  })
  const prepared = getBoundPluginHostMethod('terminal.sendText')!.prepare({
    terminalId: handle,
    ...params
  })
  if (!prepared.ok) {
    throw new Error(prepared.issue)
  }
  const out = await prepared.execute({
    pluginId: PLUGIN.key,
    surface: 'worker',
    services,
    scope: createPluginHostCallScope(admitted, () => admitted, caller)
  })
  return out?.value
}

describe("a plugin's terminal.sendText marks the pane as the plugin's (BAD-1923)", () => {
  it("marks a person's pane when the plugin submits a line", async () => {
    expect(await forkPaneAgentTyped(PTY)).toBeNull()
    expect(await pluginSendsText({ text: 'make deploy', enter: true })).toEqual({ accepted: true })
    expect(written.join('')).toContain('make deploy')
    expect(await forkPaneAgentTyped(PTY)).toBe('plugin Made-up Board (made-up-publisher.board)')
  })

  it("clears the mark for a line a person's press in the plugin's frame sent", async () => {
    forkMarkPaneAgentTyped(PTY, 'an earlier agent')
    await pluginSendsText({ text: 'ls', enter: true }, { forkPersonPress: true })
    expect(await forkPaneAgentTyped(PTY)).toBeNull()
  })
})
