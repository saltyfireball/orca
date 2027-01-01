// BAD-2358: apart from their owners so the CLI can name these files without loading the chat host.
import { join } from 'node:path'

export const JOURNAL_DOMAIN_SCHEMA_VERSION = 2

export function journalDatabasePath(stateDirectory: string): string {
  return join(stateDirectory, 'agent-session-journal.db')
}

export function journalDomainDatabasePath(stateDirectory: string): string {
  return join(stateDirectory, 'agent-session-domain.db')
}
