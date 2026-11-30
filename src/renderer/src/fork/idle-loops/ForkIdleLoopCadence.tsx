// BAD-1206 (FORK.md): mounted once at the app root. Loads the stepped cadence for the app's endless
// loops and puts every spin and pulse on the document clock, so loops in view step on the same
// frames: unanchored, each one started at its own mount time and drew frames of its own.
import { useEffect } from 'react'
import './idle-loop-cadence.css'

const ANCHORED_LOOP_NAMES = new Set(['spin', 'pulse'])

/** Sets a started spin or pulse loop's start time to the document clock's zero. */
export function anchorLoopToDocumentClock(event: AnimationEvent): void {
  if (!ANCHORED_LOOP_NAMES.has(event.animationName)) {
    return
  }
  const target = event.target
  if (!(target instanceof Element) || typeof target.getAnimations !== 'function') {
    return
  }
  for (const animation of target.getAnimations()) {
    if (
      animation instanceof CSSAnimation &&
      animation.animationName === event.animationName &&
      animation.startTime !== 0
    ) {
      animation.startTime = 0
    }
  }
}

/** Installs the document-wide anchor; returns its removal. */
export function installIdleLoopClock(doc: Document = document): () => void {
  // Capture: a start inside a subtree that stops propagation is still anchored.
  doc.addEventListener('animationstart', anchorLoopToDocumentClock, true)
  return () => doc.removeEventListener('animationstart', anchorLoopToDocumentClock, true)
}

export function ForkIdleLoopCadence(): null {
  useEffect(() => installIdleLoopClock(), [])
  return null
}
