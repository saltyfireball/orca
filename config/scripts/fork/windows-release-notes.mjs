#!/usr/bin/env node
// Fork (BAD-2065): the Windows section of a release's notes, worded from how the installers being
// attached were signed. Each build job records its signing mode beside its installer (after the
// Authenticode check of a signed build), and windows-publish.sh writes the section from the records.
//
//   node config/scripts/fork/windows-release-notes.mjs record <azure|unsigned> <x64|arm64> <dir>
//       writes the arch's record: the mode only, never who signed (release notes are public)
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

function checkMode(mode) {
  if (mode !== 'azure' && mode !== 'unsigned') {
    throw new Error(`Unknown Windows signing mode "${mode}"; expected azure or unsigned`)
  }
  return mode
}

// One line per bullet: GitHub renders a line break inside a release's bullet as one.
function signingLine(installers, mode) {
  const files = installers.map((entry) => `\`${entry.file}\``).join(' and ')
  const subject = `- ${files} ${installers.length > 1 ? 'are' : 'is'}`
  return mode === 'unsigned'
    ? `${subject} not code-signed. Windows SmartScreen says "Windows protected your PC" on the first run: choose More info, then Run anyway. Updates install without asking again.`
    : `${subject} code-signed (Azure Artifact Signing).`
}

/** `modes` maps each attached arch to its signing mode. */
export function windowsReleaseNotes(modes) {
  const groups = new Map()
  const attached = []
  for (const [arch, mode] of Object.entries(modes)) {
    const installer = installerOf(arch)
    attached.push(installer)
    groups.set(checkMode(mode), [...(groups.get(mode) ?? []), installer])
  }
  if (attached.length === 0) {
    throw new Error('No Windows installer to describe')
  }
  const names = attached.map((entry) => `\`${entry.file}\` (${entry.label})`).join(' and ')
  return [
    '## Windows',
    '',
    `- ${names} ${attached.length > 1 ? 'install' : 'installs'} Blackfish for the current user, beside any stock Orca install. It updates from these releases.`,
    ...[...groups].map(([mode, installers]) => signingLine(installers, mode)),
    ''
  ].join('\n')
}

function main([command, ...args]) {
  if (command === 'record' && args.length === 3) {
    const [mode, arch, dir] = args
    writeFileSync(recordPath(dir, arch), `${JSON.stringify({ mode: checkMode(mode) })}\n`)
    console.log(`Recorded the ${arch} installer as ${mode}`)
    return
  }
  if (command === 'notes' && args.length >= 2) {
    const [dir, ...arches] = args
    const modes = arches.map((arch) => [
      arch,
      JSON.parse(readFileSync(recordPath(dir, arch), 'utf8')).mode
    ])
    process.stdout.write(windowsReleaseNotes(Object.fromEntries(modes)))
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
