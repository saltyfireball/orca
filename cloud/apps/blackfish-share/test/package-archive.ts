// Builds small package archives the way the desktop does (ustar in gzip, manifest first) for tests.
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

function header(path: string, size: number): Buffer {
  const block = Buffer.alloc(512, 0)
  block.write(path, 0, 100, 'utf8')
  block.write('0000644\0', 100, 'ascii')
  block.write('0000000\0', 108, 'ascii')
  block.write('0000000\0', 116, 'ascii')
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  block.write('00000000000\0', 136, 'ascii')
  block.write('        ', 148, 'ascii')
  block.write('0', 156, 'ascii')
  block.write('ustar\0', 257, 'ascii')
  block.write('00', 263, 'ascii')
  let sum = 0
  for (const byte of block) {
    sum += byte
  }
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return block
}

export function tarGz(entries: { path: string; body: string }[]): Buffer {
  const parts: Buffer[] = []
  for (const entry of entries) {
    const body = Buffer.from(entry.body, 'utf8')
    parts.push(header(entry.path, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512))
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

export function skillArchive(input: { packageId: string; versionId: string; name: string; description?: string }) {
  const manifest = {
    schemaVersion: 1,
    packageId: input.packageId,
    versionId: input.versionId,
    name: input.name,
    description: input.description ?? 'Formats release notes.',
    createdAt: '2026-12-01T00:00:00.000Z',
    files: [],
    packageDigest: 'a'.repeat(64)
  }
  return tarGz([
    { path: 'manifest.json', body: JSON.stringify(manifest) },
    { path: 'SKILL.md', body: '# Release notes\n' }
  ])
}

export function botArchive(input: { packageId: string; versionId: string; displayName: string }) {
  const manifest = {
    schemaVersion: 1,
    kind: 'bot',
    packageId: input.packageId,
    versionId: input.versionId,
    name: `bot-${input.packageId.toLowerCase().slice(0, 20)}`,
    displayName: input.displayName,
    description: 'Answers questions about the garden.',
    createdAt: '2026-12-01T00:00:00.000Z',
    files: [],
    botDigest: 'b'.repeat(64)
  }
  return tarGz([
    { path: 'dev.orca.bot-sharing/manifest.json', body: JSON.stringify(manifest) },
    { path: 'bot.json', body: '{}' }
  ])
}
