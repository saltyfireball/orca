// BAD-2096 (FORK.md "An approval that just appeared takes no answer for half a second"): a click or
// key meant for something else does not answer an approval card that appeared by itself.
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode
} from 'react'
import { FORK_APPROVAL_ARRIVAL_MS } from '../../../../shared/fork/approval-arrival'

/** False outside a chat, so a card on a screen the person opened never waits. */
const ChatSettled = createContext(false)

/** Around one chat: a card that mounts once the chat has been on screen a moment came by itself; one
 *  that is there as the chat opens, loads or is switched to did not. */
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

type HeldPressProps = Pick<
  HTMLAttributes<HTMLElement>,
  'onPointerDownCapture' | 'onKeyDownCapture' | 'onClickCapture'
>

/** `arriving` while the card takes no answer. Its buttons stay focusable (`aria-disabled`), and
 *  `heldPress` on the card drops their presses, also one begun in that time and let go after it. */
export function useForkApprovalArrival(opened = false): {
  arriving: boolean
  heldPress: HeldPressProps
} {
  const settled = useContext(ChatSettled)
  const [held, setHeld] = useState(settled && !opened)
  const pressBegan = useRef(false)
  useEffect(() => {
    if (!held) {
      return
    }
    const timer = setTimeout(() => setHeld(false), FORK_APPROVAL_ARRIVAL_MS)
    return () => clearTimeout(timer)
  }, [held])
  const arriving = held && settled && !opened
  return {
    arriving,
    heldPress: {
      onPointerDownCapture: () => {
        pressBegan.current = arriving
      },
      onKeyDownCapture: (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') {
          return
        }
        if (!event.repeat) {
          pressBegan.current = arriving
        }
        if (arriving) {
          event.preventDefault()
          event.stopPropagation()
        }
      },
      onClickCapture: (event) => {
        if (arriving || pressBegan.current) {
          event.preventDefault()
          event.stopPropagation()
        }
        pressBegan.current = false
      }
    }
  }
}
