// BAD-1997: BAD-1958 closes the person copy window only for adb an agent names in a shell call the
// command guard reads (Claude's terminal hook and chats). adb run by a script, or by a harness whose
// shell calls Orca does not read (a Codex chat), passed unseen. This puts an `adb` of Orca's own
// first on the PATH of every terminal and chat Orca starts: it writes a mark for the device the
// call names (or for every device) and then runs the next adb on PATH. A device copy is written
// only when no mark is newer than the person's input (forkPersonCopyAllowed).
import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'

/** The env key the shell startup files read to put the shim back first after a login profile. */
export const ADB_SHIM_DIR_ENV = 'ORCA_FORK_ADB_SHIM_DIR'
export const ADB_EVERY_MARK = 'every'
const SERIAL = /^[A-Za-z0-9._:-]+$/

let shim: { dir: string; marks: string } | null = null

/** The shim script: mark, then run the next adb on PATH with Orca's folder taken out of PATH. */
export function buildAdbShimScript(dir: string, marks: string): string {
  return `#!/bin/sh
# Orca (BAD-1997): notes that adb ran so a device copy after it is not put on the host clipboard.
orca_shim_dir=${quotePosixShell(dir)}
orca_marks=${quotePosixShell(marks)}
orca_serial=
orca_every=
orca_next_is_serial=
for orca_arg in "$@"; do
  if [ -n "$orca_next_is_serial" ]; then orca_serial=$orca_arg; orca_next_is_serial=; continue; fi
  case $orca_arg in
    -s) orca_next_is_serial=1 ;;
    -d|-e|-t|-t*|-s*|-H|-P|-L) orca_every=1 ;;
    -*) ;;
    *) break ;;
  esac
done
if [ -n "$orca_every" ]; then orca_serial=
elif [ -z "$orca_serial" ]; then orca_serial=\${ANDROID_SERIAL:-}; fi
case $orca_serial in
  ''|*[!A-Za-z0-9._:-]*) orca_mark=${ADB_EVERY_MARK} ;;
  *) orca_mark="s-$orca_serial" ;;
esac
if ! { mkdir -p "$orca_marks" && echo "$$" > "$orca_marks/$orca_mark"; } 2>/dev/null; then
  echo "adb: Orca could not note this adb call in $orca_marks, so it does not run" >&2
  exit 1
fi
orca_path=
orca_real=
orca_ifs=$IFS
IFS=:
for orca_entry in $PATH; do
  if [ -z "$orca_entry" ] || [ "$orca_entry" = "$orca_shim_dir" ]; then continue; fi
  if [ -f "$orca_entry/adb" ] && [ "$orca_entry/adb" -ef "$orca_shim_dir/adb" ]; then continue; fi
  orca_path=\${orca_path:+$orca_path:}$orca_entry
  if [ -z "$orca_real" ] && [ -f "$orca_entry/adb" ] && [ -x "$orca_entry/adb" ]; then
    orca_real=$orca_entry/adb
  fi
done
IFS=$orca_ifs
if [ -z "$orca_real" ]; then
  echo "adb: command not found" >&2
  exit 127
fi
PATH=$orca_path
export PATH
exec "$orca_real" "$@"
`
}

/** Writes the shim under the user data folder; POSIX hosts only (a Windows adb is not wrapped). */
export function installForkAdbCallShim(
  userDataPath: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform === 'win32') {
    return null
  }
  const root = join(userDataPath, 'fork-adb-shim')
  const dir = join(root, 'bin')
  const marks = join(root, 'calls')
  try {
    mkdirSync(dir, { recursive: true })
    mkdirSync(marks, { recursive: true })
    const path = join(dir, 'adb')
    const script = buildAdbShimScript(dir, marks)
    let current: string | null = null
    try {
      current = readFileSync(path, 'utf8')
    } catch {
      current = null
    }
    if (current !== script) {
      writeFileAtomically(path, script, { mode: 0o755 })
    }
    chmodSync(path, 0o755)
    shim = { dir, marks }
    return dir
  } catch (error) {
    console.warn(
      '[fork-adb-shim] could not write the adb shim; scripts that run adb are unseen',
      error
    )
    shim = null
    return null
  }
}

/** Test seam. */
export function resetForkAdbCallShim(): void {
  shim = null
}

/** Puts the shim's folder first on a child's PATH, after Orca's CLI folder when that leads it. */
export function forkPrependAdbShim(env: Record<string, string>, pathKey: string): void {
  if (!shim) {
    return
  }
  const dir = shim.dir
  const entries = (env[pathKey] ?? '').split(':').filter((e) => e.length > 0 && e !== dir)
  const at = entries.length > 0 && entries[0] === env.ORCA_CLI_BIN_DIR ? 1 : 0
  entries.splice(at, 0, dir)
  env[pathKey] = entries.join(':')
  env[ADB_SHIM_DIR_ENV] = dir
}

function markAt(name: string): number | null {
  try {
    return statSync(join(shim!.marks, name)).mtimeMs
  } catch {
    return null
  }
}

/** The time of the latest adb call through the shim that may have driven this device, else null. */
export function forkAdbShimCallAt(serial: string): number | null {
  if (!shim) {
    return null
  }
  const times = [markAt(ADB_EVERY_MARK), SERIAL.test(serial) ? markAt(`s-${serial}`) : null]
  const known = times.filter((at): at is number => at !== null)
  return known.length === 0 ? null : Math.max(...known)
}
