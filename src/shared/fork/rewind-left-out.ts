// BAD-2198 (FORK.md): what a chat says after a rewind that left files behind a linked folder alone.
import { forkRewindNames } from './rewind-hand-made'

export function forkRewindLeftOutText(links: readonly string[]): string {
  return `Files behind ${links.length === 1 ? 'a linked folder were' : 'linked folders were'} not rewound: ${forkRewindNames(links)}.`
}
