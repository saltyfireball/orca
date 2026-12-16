// Reads the package manifest out of an uploaded .tar.gz: the archives the desktop writes
// (writeSkillTarGzip) are plain ustar with the manifest among the first entries, so only the
// head of the archive is inflated.

const BLOCK = 512
const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_ENTRIES_SCANNED = 4

function text(header: Uint8Array, offset: number, length: number): string {
  const slice = header.subarray(offset, offset + length)
  const end = slice.indexOf(0)
  return new TextDecoder().decode(end === -1 ? slice : slice.subarray(0, end))
}

function octal(header: Uint8Array, offset: number, length: number): number {
  const value = text(header, offset, length).trim()
  if (!/^[0-7]+$/.test(value)) {
    throw new Error('archive-header-invalid')
  }
  return Number.parseInt(value, 8)
}

/** Pulls inflated bytes on demand from a gzip stream. */
class ByteReader {
  private buffer = new Uint8Array(0)
  private done = false

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  async take(count: number): Promise<Uint8Array | null> {
    while (this.buffer.length < count && !this.done) {
      const next = await this.reader.read()
      if (next.done) {
        this.done = true
        break
      }
      const joined = new Uint8Array(this.buffer.length + next.value.length)
      joined.set(this.buffer)
      joined.set(next.value, this.buffer.length)
      this.buffer = joined
    }
    if (this.buffer.length < count) {
      return null
    }
    const head = this.buffer.slice(0, count)
    this.buffer = this.buffer.slice(count)
    return head
  }

  async close(): Promise<void> {
    await this.reader.cancel().catch(() => undefined)
  }
}

/** The first entry whose path is one of `paths`, parsed as JSON; throws when none comes early. */
export async function readArchiveManifest(
  archive: ReadableStream<Uint8Array>,
  paths: readonly string[]
): Promise<{ path: string; manifest: unknown }> {
  const inflated = archive.pipeThrough(new DecompressionStream('gzip'))
  const reader = new ByteReader(inflated.getReader())
  try {
    for (let entry = 0; entry < MAX_ENTRIES_SCANNED; entry += 1) {
      const header = await reader.take(BLOCK)
      if (!header || header.every((byte) => byte === 0)) {
        break
      }
      if (text(header, 257, 5) !== 'ustar') {
        throw new Error('archive-header-invalid')
      }
      const type = header[156]
      const size = octal(header, 124, 12)
      const name = text(header, 0, 100)
      const prefix = text(header, 345, 155)
      const path = prefix ? `${prefix}/${name}` : name
      const padded = Math.ceil(size / BLOCK) * BLOCK
      const regular = type === 0 || type === 0x30
      if (regular && paths.includes(path)) {
        if (size > MAX_MANIFEST_BYTES) {
          throw new Error('archive-manifest-too-large')
        }
        const body = await reader.take(padded)
        if (!body) {
          throw new Error('archive-truncated')
        }
        return { path, manifest: JSON.parse(new TextDecoder().decode(body.subarray(0, size))) }
      }
      if (padded > MAX_MANIFEST_BYTES * 8 || !(await reader.take(padded))) {
        break
      }
    }
  } finally {
    await reader.close()
  }
  throw new Error('archive-manifest-missing')
}
