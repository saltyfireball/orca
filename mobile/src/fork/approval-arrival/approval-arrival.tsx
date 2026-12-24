// BAD-2096: the phone's half of src/renderer/src/fork/approval-arrival: a tap meant for something
// else does not answer an approval card that just appeared by itself.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type { HostInstance } from 'react-native'
import { FORK_APPROVAL_ARRIVAL_MS } from '../../../../src/shared/fork/approval-arrival'

/** False outside a chat, so a card on a screen the person opened never waits. */
const ChatSettled = createContext(false)

/** Around one chat: a card that mounts once the chat has been on screen a moment came by itself; one
 *  that is there as the chat opens or loads did not. */
export function ForkApprovalArrivals({
  scope,
  shown,
  children
}: {
  scope: string
  shown: boolean
  children: ReactNode
}): React.JSX.Element {
  const [settledScope, setSettledScope] = useState<string | null>(null)
  useEffect(() => {
    if (!shown) {
      return
    }
    const timer = setTimeout(() => setSettledScope(scope), FORK_APPROVAL_ARRIVAL_MS)
    return () => {
      clearTimeout(timer)
      setSettledScope(null)
    }
  }, [scope, shown])
  return <ChatSettled value={shown && settledScope === scope}>{children}</ChatSettled>
}

/** True while the card takes no answer. */
export function useForkApprovalArriving(opened = false): boolean {
  const settled = useContext(ChatSettled)
  const [held, setHeld] = useState(settled && !opened)
  useEffect(() => {
    if (!held) {
      return
    }
    const timer = setTimeout(() => setHeld(false), FORK_APPROVAL_ARRIVAL_MS)
    return () => clearTimeout(timer)
  }, [held])
  return held && settled && !opened
}

/** On a page react-native-web says `aria-disabled` only for a disabled button, which would also miss
 *  the start of a press; this says it for a held one. */
export function useForkHeldOnPage(held: boolean): React.RefObject<HostInstance | null> {
  const ref = useRef<HostInstance | null>(null)
  useLayoutEffect(() => {
    const node: unknown = ref.current
    if (!held || typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) {
      return
    }
    node.setAttribute('aria-disabled', 'true')
    return () => node.removeAttribute('aria-disabled')
  }, [held])
  return ref
}
