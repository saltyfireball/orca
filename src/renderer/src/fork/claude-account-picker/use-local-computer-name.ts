// BAD-1704 (FORK.md): the picker heading names this computer, so whose accounts it lists is plain.
import { useEffect, useState } from 'react'

let cached: string | null = null
let pending: Promise<string> | null = null

function shortName(hostname: string): string {
  return hostname.trim().replace(/\.local$/i, '')
}

function readLocalComputerName(): Promise<string> {
  pending ??= window.api.app
    .getLocalHostname()
    .then((hostname) => (cached = shortName(hostname)))
    .catch(() => (cached = ''))
  return pending
}

/** This computer's name, or '' until known (and on a web client, which has none). */
export function useLocalComputerName(enabled: boolean): string {
  const [name, setName] = useState(cached ?? '')
  useEffect(() => {
    if (!enabled || cached !== null) {
      return
    }
    let live = true
    void readLocalComputerName().then((value) => {
      if (live) {
        setName(value)
      }
    })
    return () => {
      live = false
    }
  }, [enabled])
  return enabled ? (cached ?? name) : ''
}
