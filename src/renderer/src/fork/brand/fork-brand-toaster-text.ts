// Blackfish branding (BAD-1985, FORK.md "Orca only in Acknowledgements and Licenses"): a bare
// `toast(text)`, a toast whose title is a React node and a description passed as plain data skip
// fork-brand-toasts.ts's wrapper of sonner's toast kinds, so an English literal upstream wrote there
// ("Update Orca on this host") still named Orca. The toaster's own subtree is watched instead and
// its text names the product Blackfish as it is shown. Only the toaster is watched, never the page.
import { useEffect, type RefObject } from 'react'
import { forkBrandText } from '../../../../shared/fork/brand/fork-brand'

function brandTextNode(node: Node): void {
  const value = node.nodeValue
  if (value && value.includes('Orca')) {
    const branded = forkBrandText(value)
    // forkBrandText never yields "Orca" again, so the observer's next pass changes nothing.
    if (branded !== value) {
      node.nodeValue = branded
    }
  }
}

/** Names the product Blackfish in every text node under root (a toast or the whole toaster). */
export function brandToasterText(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    brandTextNode(root)
    return
  }
  const doc = root.ownerDocument ?? (root as Document)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    brandTextNode(node)
  }
}

/** Watches the toaster's wrapper and brands each toast's text as sonner renders it. */
export function watchForkBrandToasterText(root: Element): () => void {
  brandToasterText(root)
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') {
        brandTextNode(record.target)
      } else {
        record.addedNodes.forEach(brandToasterText)
      }
    }
  })
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true
  })
  return () => observer.disconnect()
}

/** The Toaster's one fork line: brand what its wrapper shows. */
export function useForkBrandToasterText(wrapperRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = wrapperRef.current
    return root ? watchForkBrandToasterText(root) : undefined
  }, [wrapperRef])
}
