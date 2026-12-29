import { afterEach, expect, it } from 'vitest'
import { disposeActivePtyWindowHolders } from '../../ipc/pty/delivery/pty-window-holder'
import { FakeWindow, setupHarness } from '../../ipc/pty/delivery/pty-window-holder-test-harness'
import { disposePtyIpc } from '../../ipc/pty/register-handlers'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../providers/pty/registry'
import { setPtyHostBindings } from '../../runtime/terminal/pty/pty-host-bindings'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'

const localProvider = getLocalPtyProvider()

afterEach(() => {
  disposePtyIpc()
  disposeActivePtyWindowHolders()
  setLocalPtyProvider(localProvider)
  setPtyHostBindings({})
})

const draft = (id: string) => ({ id, data: 'Fix it', inputKind: 'launch', enter: true })

it("lets a second window prompt an agent in a paired server's terminal, and no other window (BAD-2228)", async () => {
  const second = new FakeWindow()
  const { ipc, main } = setupHarness([second])
  const ask = (window: FakeWindow, id: string) =>
    ipc.invokeFrom(window.webContents, 'pty:evaluateDraftHook', draft(id))
  const onServer = toRemoteRuntimePtyId('term_1', 'server')
  const allowed = { allowed: true, text: 'Fix it', enter: true }

  expect(await ask(second, onServer)).toEqual(allowed)
  expect(await ask(main, onServer)).toEqual(allowed)
  expect(await ask(new FakeWindow(), onServer)).toEqual({ allowed: false })
  // A terminal on this computer still answers only the window that holds it.
  expect(await ask(second, 'pty-1')).toEqual({ allowed: false })
  expect(await ask(main, 'pty-1')).toEqual(allowed)
})
