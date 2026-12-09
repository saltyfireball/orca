// Fork tables (BAD-1645): one fork table in memory, rows by key in the order they were stored.
import { registerForkTableMirror, type ForkTableMirror } from './fork-tables-client'

export class ForkKeyedTable<V> implements ForkTableMirror {
  private readonly rows = new Map<string, V>()

  /** `parse` turns the load call's answer into rows; it drops any it cannot read. */
  constructor(
    readonly loadOp: string,
    private readonly parse: (rows: unknown) => Iterable<readonly [string, V]>
  ) {
    registerForkTableMirror(this)
  }

  /** A row this process stored before the load landed wins over the one read. */
  load(rows: unknown): void {
    const read = new Map(this.parse(rows))
    const kept = new Map(this.rows)
    this.rows.clear()
    for (const [key, value] of read) {
      if (!kept.has(key)) {
        this.rows.set(key, value)
      }
    }
    for (const [key, value] of kept) {
      this.rows.set(key, value)
    }
  }

  reset(): void {
    this.rows.clear()
  }

  get(key: string): V | undefined {
    return this.rows.get(key)
  }

  has(key: string): boolean {
    return this.rows.has(key)
  }

  set(key: string, value: V): void {
    this.rows.set(key, value)
  }

  delete(key: string): boolean {
    return this.rows.delete(key)
  }

  entries(): IterableIterator<[string, V]> {
    return this.rows.entries()
  }

  values(): IterableIterator<V> {
    return this.rows.values()
  }

  get size(): number {
    return this.rows.size
  }
}

/** Rows a load call answered as an array of objects; anything else reads as none. */
export function loadedRows(rows: unknown): Record<string, unknown>[] {
  return Array.isArray(rows)
    ? rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    : []
}
