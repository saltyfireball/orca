// BAD-1923 (FORK.md "A plugin's calls do not count as a person's"): main reads a plugin's runtime
// call as the plugin's own, which asks a person for owner-held methods and marks the panes it
// starts. A call a person's press or click in the plugin's frame made goes at once: the frame host
// marks that one call (`forkPersonPress`), once per press. An isolated guest's press is the serial
// its preload reads in the isolated world, which page script cannot forge; a components panel's is
// a settled press on Orca's own controls. A srcdoc iframe's activation is the window's, which any
// keystroke in Orca sets, so it never vouches.
import type { PluginFrameMessageContext } from '../../components/plugins/frames/plugin-frame-host-lanes'

/** One judge per frame: true once for each new press, on the call it made. */
export function createForkFramePersonPress(
  consumeHostPress?: () => boolean
): (context: PluginFrameMessageContext) => boolean {
  let consumed = 0
  return (context) => {
    if (consumeHostPress) {
      return consumeHostPress()
    }
    const gesture = context.gesture ?? 0
    if (context.transport !== 'guest' || gesture <= consumed) {
      return false
    }
    consumed = gesture
    return true
  }
}

/** The field the panel action call carries for a person's press. */
export function forkPersonPressField(pressed: boolean): { forkPersonPress?: true } {
  return pressed ? { forkPersonPress: true } : {}
}
