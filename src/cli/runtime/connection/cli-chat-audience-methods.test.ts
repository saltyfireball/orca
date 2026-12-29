// Fork (BAD-1441): a paired host admits a chat method only from a client that says it speaks chats.
// The CLI says so per method (clientCapabilitiesFor). This test walks the host's RPC handlers in
// src/main, finds each one that reaches the chat gate (structured-agent-session-gate.ts) directly or
// through the helpers it calls, keeps those the CLI calls, and runs the host's real gate with the
// capabilities the CLI sends for each. A new CLI command behind the gate fails here until it is in
// CLI_CHAT_AUDIENCE_METHODS; a method that needs no chat audience must send the plain list.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CLI_CHAT_AUDIENCE_METHODS,
  CLI_CLIENT_CAPABILITIES,
  clientCapabilitiesFor
} from './websocket-transport'
import {
  requireStructuredAgentAudience,
  requireStructuredCapability
} from '../../../main/runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { FORK_AGENT_STOP_METHOD } from '../../../shared/fork/agent-chat-stop'
import { FORK_CHAT_CONTINUE_METHOD } from '../../../shared/fork/limit-stop'
import type { RpcContext } from '../../../main/runtime/rpc/core'

const SRC = resolve(__dirname, '../../..')
const GATE_MODULE = join(
  SRC,
  'main/runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate.ts'
)
// The gate's functions that refuse a client without the chat capabilities. Rename has its own
// gate (requireRenameStructuredHost) that also admits the CLI's rename-only capability.
const GATE_FUNCTIONS = [
  'requireStructuredCapability',
  'requireStructuredAgentAudience',
  'requireStructuredCreateSupportAdmission',
  'requireStructuredHost',
  'requireStructuredSessionHost',
  'installedStructuredSessionHost',
  'requireStructuredCleanupHost',
  'requireInstalledStructuredHost'
]
const AGENTS = ['claude', 'codex', 'gemini', 'opencode', 'pi', 'cursor', 'antigravity']

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') {
        out.push(...sourceFiles(path))
      }
    } else if (/\.tsx?$/.test(entry.name) && !/\.(test|test-fixture|d)\.tsx?$/.test(entry.name)) {
      out.push(path)
    }
  }
  return out
}

function resolveImport(from: string, specifier: string): string | null {
  const shared = specifier.startsWith('#shared/')
  if (!shared && !specifier.startsWith('.')) {
    return null
  }
  const base = shared ? join(SRC, specifier.slice(1)) : resolve(dirname(from), specifier)
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

/** Value imports: local name -> [module, exported name]. */
function importsOf(file: string, text: string): Map<string, [string, string]> {
  const out = new Map<string, [string, string]>()
  for (const match of text.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/g)) {
    const module = match[1] ? null : resolveImport(file, match[3])
    if (!module) {
      continue
    }
    for (const raw of match[2].split(',')) {
      const part = raw.trim()
      if (!part || part.startsWith('type ')) {
        continue
      }
      const [exported, local] = part.split(/\s+as\s+/)
      out.set((local ?? exported).trim(), [module, exported.trim()])
    }
  }
  return out
}

const calls = (text: string, name: string) => new RegExp(`\\b${name}\\s*[(<]`).test(text)

function exportedNames(text: string): string[] {
  return [
    ...text.matchAll(/export\s+(?:async\s+)?(?:function\s*\*?|const|let|class)\s+([A-Za-z0-9_$]+)/g)
  ].map((m) => m[1])
}

type HostMethod = { file: string; name: string; constant: string | null }

/** Host RPC methods whose handler reaches the chat gate, with the identifier naming each, if any. */
function gatedHostMethods(): HostMethod[] {
  const files = sourceFiles(join(SRC, 'main')).map((file) => {
    const text = readFileSync(file, 'utf8')
    return { file, text, imports: importsOf(file, text) }
  })
  const gated = new Map<string, Set<string>>([[GATE_MODULE, new Set(GATE_FUNCTIONS)]])
  const callsGated = (text: string, imports: Map<string, [string, string]>) =>
    [...imports].some(
      ([local, [module, exported]]) => gated.get(module)?.has(exported) && calls(text, local)
    )
  // A helper module that calls the gate, or a gated helper, gates every export it has.
  for (let changed = true; changed;) {
    changed = false
    for (const { file, text, imports } of files) {
      if (file === GATE_MODULE || gated.has(file) || !callsGated(text, imports)) {
        continue
      }
      gated.set(file, new Set(exportedNames(text)))
      changed = true
    }
  }
  const methods: HostMethod[] = []
  for (const { file, text, imports } of files) {
    // defineMethod and its wrappers (defineLayoutWriteMethod, ...).
    const blocks = text.split(/define[A-Za-z]*Method\(\{/).slice(1)
    if (blocks.length === 0) {
      continue
    }
    // Local helpers: a function in this file that calls a gated name gates the handler that calls it.
    const localGated = [...text.matchAll(/function\s+([A-Za-z0-9_$]+)\s*[(<]([\s\S]*?)\n\}/g)]
      .filter((m) => callsGated(m[2], imports))
      .map((m) => m[1])
    for (const block of blocks) {
      const named = block.match(/^\s*name:\s*(?:'([^']+)'|([A-Z0-9_]+))/)
      if (!named) {
        continue
      }
      if (!callsGated(block, imports) && !localGated.some((name) => calls(block, name))) {
        continue
      }
      let name = named[1]
      const constant = named[2] ?? null
      if (constant) {
        const source = imports.get(constant)?.[0] ?? file
        const value = readFileSync(source, 'utf8').match(
          new RegExp(`const\\s+${constant}(?:\\s*:[^=]+)?\\s*=\\s*'([^']+)'`)
        )
        name = value![1]
      }
      methods.push({ file, name, constant })
    }
  }
  return methods
}

const cliText = sourceFiles(join(SRC, 'cli'))
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n')
const cliCalls = (method: HostMethod) =>
  cliText.includes(`'${method.name}'`) ||
  (method.constant !== null && new RegExp(`\\b${method.constant}\\b`).test(cliText))

/** Reach a gated module without being refused by it: status.get reads whether a paired client's
 *  chats are hidden (upstream v1.4.310) only to say so in its answer. */
const REPORTS_GATE_ONLY = new Set(['status.get'])
const hostMethods = gatedHostMethods().filter((method) => !REPORTS_GATE_ONLY.has(method.name))
const cliGated = [...new Set(hostMethods.filter(cliCalls).map((m) => m.name))].sort()

function pairedCli(method: string): Pick<RpcContext, 'clientKind' | 'clientCapabilities'> {
  return { clientKind: 'runtime', clientCapabilities: clientCapabilitiesFor(method) as never }
}

describe('chat capabilities the CLI sends a paired host', () => {
  it('finds the CLI methods behind the chat gate, the two BAD-1441 added among them', () => {
    expect(cliGated).toEqual(
      expect.arrayContaining([
        'agent.read',
        'agent.send',
        'agent.wait',
        FORK_AGENT_STOP_METHOD,
        FORK_CHAT_CONTINUE_METHOD,
        'agentSession.modelCatalog',
        'fork.sessionExport.read',
        'agentSession.reveal'
      ])
    )
    // Listing and showing agents read no chat journal: they stay on the plain list.
    expect(cliGated).not.toContain('agent.list')
    expect(cliGated).not.toContain('agent.show')
  })

  it.each(cliGated)("%s passes the host's chat gate for every agent", (method) => {
    const ctx = pairedCli(method) as RpcContext
    expect(() => requireStructuredCapability(ctx)).not.toThrow()
    for (const agent of AGENTS) {
      expect(() => requireStructuredAgentAudience(ctx, agent)).not.toThrow()
    }
  })

  it('the plain list is refused by the gate (what each method above fails with without its entry)', () => {
    const ctx = { clientKind: 'runtime', clientCapabilities: CLI_CLIENT_CAPABILITIES } as never
    expect(() => requireStructuredCapability(ctx)).toThrow('structured_agent_session_unsupported')
  })

  it('every table entry is a CLI method behind the gate, and every other method sends the plain list', () => {
    expect(Object.keys(CLI_CHAT_AUDIENCE_METHODS).sort()).toEqual(cliGated)
    for (const method of [
      'fork.sleepers.list',
      'fork.sleepers.sleep',
      'agent.list',
      'settings.get'
    ]) {
      expect(clientCapabilitiesFor(method)).toBe(CLI_CLIENT_CAPABILITIES)
    }
  })
})
