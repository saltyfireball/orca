#!/usr/bin/env node
// Fork (BAD-2065): the Windows section of a release's notes, worded from how the installers being
// attached were signed. Each build job records its signing mode beside its installer (after the
// Authenticode check of a signed build), and windows-publish.sh writes the section from the records.
//
//   node config/scripts/fork/windows-release-notes.mjs record <azure|unsigned> <x64|arm64> <dir>
//       writes the arch's record; azure names FORK_WIN_PUBLISHER_NAME
//   node config/scripts/fork/windows-release-notes.mjs notes <dir> <x64|arm64>...
//       prints the section for the arches attached
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const INSTALLERS = {
  x64: { file: 'blackfish-windows-setup.exe', label: 'x64' },
  arm64: { file: 'blackfish-windows-setup-arm64.exe', label: 'Arm' }
}

function installerOf(arch) {
  if (!Object.hasOwn(INSTALLERS, arch)) {
    throw new Error(`Unknown Windows arch "${arch}"; expected x64 or arm64`)
  }
  return INSTALLERS[arch]
}

const recordPath = (dir, arch) => {
  installerOf(arch)
  return join(dir, `blackfish-windows-signing-${arch}.json`)
}

function checkRecord({ mode, publisher }) {
  if (mode === 'unsigned') {
    return { mode }
  }
  if (mode !== 'azure') {
    throw new Error(`Unknown Windows signing mode "${mode}"; expected azure or unsigned`)
  }
  const name = typeof publisher === 'string' ? publisher.trim() : ''
  if (!name) {
    throw new Error('A signed Windows build needs its publisher name (FORK_WIN_PUBLISHER_NAME)')
  }
  return { mode, publisher: name }
}

// One line per bullet: GitHub renders a line break inside a release's bullet as one.
function signingLine(installers, record) {
  const files = installers.map((entry) => `\`${entry.file}\``).join(' and ')
  const subject = `- ${files} ${installers.length > 1 ? 'are' : 'is'}`
  return record.mode === 'unsigned'
    ? `${subject} not code-signed. Windows SmartScreen says "Windows protected your PC" on the first run: choose More info, then Run anyway. Updates install without asking again.`
    : `${subject} code-signed by \`${record.publisher}\` (Azure Trusted Signing). If Windows SmartScreen still warns about a new release, choose More info and check that the publisher is that name before you run it. Updates install without asking again.`
}

/** `records` maps each attached arch to its { mode, publisher }. */
export function windowsReleaseNotes(records) {
  const groups = new Map()
  const attached = []
  for (const [arch, raw] of Object.entries(records)) {
    const installer = installerOf(arch)
    const record = checkRecord(raw)
    attached.push(installer)
    const key = JSON.stringify(record)
    const group = groups.get(key) ?? { record, installers: [] }
    group.installers.push(installer)
    groups.set(key, group)
  }
  if (attached.length === 0) {
    throw new Error('No Windows installer to describe')
  }
  const names = attached.map((entry) => `\`${entry.file}\` (${entry.label})`).join(' and ')
  return [
    '## Windows',
    '',
    `- ${names} ${attached.length > 1 ? 'install' : 'installs'} Blackfish for the current user, beside any stock Orca install. It updates from these releases.`,
    ...[...groups.values()].map((group) => signingLine(group.installers, group.record)),
    ''
  ].join('\n')
}

function main([command, ...args]) {
  if (command === 'record' && args.length === 3) {
    const [mode, arch, dir] = args
    const record = checkRecord({ mode, publisher: process.env.FORK_WIN_PUBLISHER_NAME })
    writeFileSync(recordPath(dir, arch), `${JSON.stringify(record)}\n`)
    console.log(`Recorded the ${arch} installer as ${mode}`)
    return
  }
  if (command === 'notes' && args.length >= 2) {
    const [dir, ...arches] = args
    const records = arches.map((arch) => [
      arch,
      JSON.parse(readFileSync(recordPath(dir, arch), 'utf8'))
    ])
    process.stdout.write(windowsReleaseNotes(Object.fromEntries(records)))
    return
  }
  throw new Error(
    'usage: windows-release-notes.mjs record <azure|unsigned> <arch> <dir> | notes <dir> <arch>...'
  )
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}
