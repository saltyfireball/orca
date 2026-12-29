// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import {
  createTerminalStreamFixtures,
  type MultiplexSubscriptionCallbacks
} from '@/components/terminal-pane/pty-transport/remote/remote-runtime-pty-transport-stream-fixtures'
import { pasteDraftWhenAgentReady } from '@/lib/agent-session/messaging/paste/agent-paste-draft'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import { installWebPreloadApi } from '@/web/web-preload-api'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame
} from '#shared/terminal/stream/terminal-stream-protocol'

const CLAUDE_COMPOSER = '\x1b[?2004h\x1b[?2031h\u276f\u00a0'

/** The browser's own window.api, with only the server at the far end of its socket faked. */
function pairWebPageWithServer(): string[] {
  const typed: string[] = []
  let callbacks: MultiplexSubscriptionCallbacks = null
  const sendBinary = vi.fn((bytes: Uint8Array<ArrayBufferLike>) => {
    if (decodeTerminalStreamFrame(bytes)?.opcode !== TerminalStreamOpcode.Subscribe) {
      return
    }
    queueMicrotask(() => {
      const { streamId } = stream.latestSubscribePayload()
      callbacks?.onResponse({
        ok: true,
        result: { type: 'subscribed', streamId, capabilities: {} }
      })
      stream.emitSnapshot(streamId, CLAUDE_COMPOSER)
    })
  })
  const stream = createTerminalStreamFixtures({ getCallbacks: () => callbacks, sendBinary })
  installWebPreloadApi()
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision: 1 }])
  Object.assign(window.api.runtimeEnvironments, {
    call: async ({ method, params }: { method: string; params: { text: string } }) => {
      if (method === 'terminal.send') {
        typed.push(params.text)
        return { ok: true, result: { send: { accepted: true } } }
      }
      if (method === 'terminal.submitInput') {
        return { ok: true, result: { input: '\r' } }
      }
      return {
        ok: true,
        result: {
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
        }
      }
    },
    subscribe: async (_args: unknown, next: MultiplexSubscriptionCallbacks) => {
      callbacks = next
      queueMicrotask(stream.emitMultiplexReady)
      return { unsubscribe: () => {}, sendBinary }
    }
  })
  return typed
}

it('types and submits a launch prompt from the web page of a server (BAD-2228)', async () => {
  const typed = pairWebPageWithServer()
  useAppStore.setState({ ptyIdsByTabId: { tab: [toRemoteRuntimePtyId('term_1', 'server')] } })

  const delivered = await pasteDraftWhenAgentReady({
    tabId: 'tab',
    agent: 'claude',
    content: 'Resolve these comments',
    submit: true,
    forcePaste: true
  })

  expect(typed).toEqual(['\x1b[200~Resolve these comments\x1b[201~', '\r'])
  expect(delivered).toBe(true)
})
