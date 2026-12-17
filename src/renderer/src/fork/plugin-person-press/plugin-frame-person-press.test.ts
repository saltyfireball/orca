// BAD-1923: through the real frame envelope handler, a plugin frame's host call carries the
// one-time person proof only for a new press: an isolated guest's fresh gesture serial, or a
// components panel's settled press on Orca's own controls. A srcdoc iframe never vouches.
import { describe, expect, it } from 'vitest'
import {
  createPluginFrameEnvelopeHandler,
  type PanelActionCall,
  type PluginFrameHostOptions
} from '../../components/plugins/frames/plugin-frame-host'
import type { PluginFrameMessageContext } from '../../components/plugins/frames/plugin-frame-host-lanes'
import { pluginRequest } from '../../../../shared/plugins/frames/plugin-protocol'

function host(extra: Partial<PluginFrameHostOptions> = {}) {
  const calls: PanelActionCall[] = []
  const handle = createPluginFrameEnvelopeHandler({
    surface: 'panel',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only posts replies to it.
    getFrameWindow: () => ({ postMessage: () => {} }) as never,
    getSessionToken: () => 'x'.repeat(40),
    callHostMethod: async (call) => {
      calls.push(call)
      return { ok: true, value: null }
    },
    ...extra
  })
  let id = 0
  const send = (context: PluginFrameMessageContext) => {
    id += 1
    handle(pluginRequest(id, 'workspace.create', { name: 'demo' }), context)
  }
  return { calls, send }
}

const marked = (calls: PanelActionCall[]) => calls.map((call) => call.forkPersonPress === true)

describe("a person's press in a plugin frame vouches for one call (BAD-1923)", () => {
  it('marks the first call of each new guest gesture only', () => {
    const { calls, send } = host()
    send({ userActivation: true, transport: 'guest', gesture: 1 })
    send({ userActivation: true, transport: 'guest', gesture: 1 })
    send({ userActivation: false, transport: 'guest', gesture: 0 })
    send({ userActivation: true, transport: 'guest', gesture: 2 })
    expect(marked(calls)).toEqual([true, false, false, true])
  })

  it('never marks a srcdoc iframe call, whose activation any key press in Orca sets', () => {
    const { calls, send } = host()
    send({ userActivation: true, transport: 'iframe' })
    expect(marked(calls)).toEqual([false])
  })

  it("marks a components panel's call only when Orca's press grant is there", () => {
    let pressed = true
    const { calls, send } = host({
      declarative: { onRender: () => {}, onError: () => {} },
      forkConsumePersonPress: () => {
        const granted = pressed
        pressed = false
        return granted
      }
    })
    send({ userActivation: false, transport: 'guest', gesture: 0 })
    send({ userActivation: false, transport: 'guest', gesture: 0 })
    expect(marked(calls)).toEqual([true, false])
  })
})
