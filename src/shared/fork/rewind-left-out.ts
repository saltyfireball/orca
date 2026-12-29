// BAD-2198 (FORK.md): what a chat says after a rewind that left files behind a linked folder alone.
import { PERSON_ASK_HIDDEN_CHARACTERS } from './pairing-person-ask-text'

const NAMED = 5

export function forkRewindLeftOutText(links: readonly string[]): string {
  const shown = links
    .slice(0, NAMED)
    .map((link) => link.replace(PERSON_ASK_HIDDEN_CHARACTERS, '?'))
    .join(', ')
  const more = links.length - NAMED
  return `Files behind ${links.length === 1 ? 'a linked folder were' : 'linked folders were'} not rewound: ${shown}${more > 0 ? ` and ${more} more` : ''}.`
}
