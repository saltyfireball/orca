// Command guards (FORK.md, BAD-2179): the stop-other-processes rule. killall, pkill and taskkill /IM
// stop every program of a name, and kill -1 every process of the user: the person's dev servers,
// other agents, Orca itself. Stopping an exact process id, or its children, stays open.
// BAD-2203: a kill whose ids were looked up by name does the same, and so does PowerShell's
// Stop-Process -Name. BAD-2302: and pm2 delete all, stop all and kill, and fuser -k.

import type { CommandGuardVerdict } from './command-guards-rules'
import type { SimpleCommand } from './command-guards-shell'

const HINT =
  'Stop only what you started, by its process id: `kill PID`, or `pkill -P PID` for its children (find the id of a port with `lsof -ti :PORT` and check what it is first). In PowerShell: `Stop-Process -Id PID`. A pm2 app by its name: `pm2 delete NAME`.'

/** Whether a command of this name stops processes, by name or by id. */
export const stopsProcesses = (name: string): boolean =>
  /^(kill|killall|pkill|taskkill(\.exe)?|pm2|fuser)$/.test(name) || isStopProcess(name)

/** PowerShell reads its command names in any case on every system. */
const isStopProcess = (name: string): boolean => /^(stop-process|spps)$/i.test(name)

/** A usage, list or version call, or signal 0, which only tests that a process is there. */
const onlyAsks = (args: readonly string[]): boolean =>
  args.every((arg) => /^(-l|-V|-h|--list|--version|--help)$/.test(arg)) ||
  (args[0] === '-0' && !args.slice(1).some((arg) => SIGNAL.test(arg) || arg === '--signal'))

/** `-9`, `-KILL`, `-SIGTERM`; -P and -F keep their glued values (`-P123`). */
const SIGNAL =
  /^-(\d+|(SIG)?(HUP|INT|QUIT|ILL|TRAP|ABRT|BUS|FPE|KILL|USR[12]|SEGV|PIPE|ALRM|TERM|CHLD|CONT|STOP|TSTP|TTIN|TTOU|URG|XCPU|XFSZ|VTALRM|PROF|WINCH|IO|INFO|PWR|SYS|RT.*))$/

/** pkill's short options that take a value (procps and BSD). */
const PKILL_VALUES = 'dFgGPrstuUA'
const PKILL_LONG_VALUES = new Set(
  'signal delimiter pidfile pgroup group parent session terminal euid uid runstates ns nslist cgroup env'.split(
    ' '
  )
)
const LIMITS = new Set(['P', 'g', 'F', 'parent', 'pgroup', 'pidfile'])

/** A parent of 0 or 1 is no limit: every program whose own parent ended is a child of 1. */
const limits = (name: string, value: string): boolean =>
  LIMITS.has(name) &&
  value !== '' &&
  !(/^(P|parent)$/.test(name) && value.split(',').some((id) => /^0*[01]?$/.test(id.trim())))

/** Whether pkill's options, which come before its pattern, keep it to a parent, a process group or a
 *  pid file; an inverted match is never kept to one. */
function pkillLimited(args: readonly string[]): boolean {
  let limited = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--' || !/^-./.test(arg)) {
      break
    }
    if (SIGNAL.test(arg)) {
      continue
    }
    if (arg.startsWith('--')) {
      const [name, glued] = arg.slice(2).split(/=(.*)/s)
      if (name === 'inverse') {
        return false
      }
      const takes = PKILL_LONG_VALUES.has(name)
      limited ||= limits(name, glued ?? args[i + 1] ?? '')
      i += takes && glued === undefined ? 1 : 0
      continue
    }
    for (let j = 1; j < arg.length; j += 1) {
      if (arg[j] === 'v') {
        return false
      }
      if (PKILL_VALUES.includes(arg[j])) {
        const glued = arg.slice(j + 1)
        limited ||= limits(arg[j], glued || (args[i + 1] ?? ''))
        i += glued ? 0 : 1
        break
      }
    }
  }
  return limited
}

/** The words kill takes as targets: `kill -1 PID` sends signal 1 to PID, `kill -9 -1` stops all. */
function killTargets(args: readonly string[]): readonly string[] {
  let signalled = false
  let i = 0
  for (; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') {
      return args.slice(i + 1)
    }
    if (/^(-s|-n|-q|--signal|--queue|--timeout)$/.test(arg)) {
      signalled ||= !/^(-q|--queue|--timeout)$/.test(arg)
      i += arg === '--timeout' ? 2 : 1
    } else if (/^-[a-zA-Z-]/.test(arg) || (!signalled && /^-\d+$/.test(arg))) {
      signalled = true
    } else {
      break
    }
  }
  return args.slice(i)
}

/** taskkill by image name: /IM (also -IM and Git Bash's //IM), or a filter on it. */
const taskkillByName = (args: readonly string[]): boolean =>
  args.some((arg) => /^(\/\/?|-)im$/i.test(arg) || /^\s*imagename\s/i.test(arg))

/** pm2's own word for every app; a name, an id or an ecosystem file is one the agent chose. */
function pm2StopsAll(args: readonly string[]): boolean {
  const [sub = '', ...names] = args.filter((arg) => !arg.startsWith('-'))
  const asks = args.some((arg) => /^(-h|--help)$/.test(arg))
  return !asks && (sub === 'kill' || (/^(delete|del|stop)$/.test(sub) && names.includes('all')))
}

/** `fuser -k 3000/tcp`, `-km`, `--kill`; a signal (`-KILL`) is in capitals. */
const fuserKills = (args: readonly string[]): boolean =>
  args.some((arg) => /^-[a-zA-Z]*k[a-zA-Z]*$|^--kill$/.test(arg))

/** `Stop-Process -Name node`: PowerShell takes any unique start of a parameter's name. */
const STOP_BY_NAME = /^-(n|na|nam|name|pro[a-z]*)(:|$)/i
/** PowerShell's `kill` is Stop-Process; the shell's own `kill -n 9 PID` names a signal. */
const KILL_BY_NAME = /^-(na|nam|name|processname)(:|$)/i

const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr', 'select-string'])
const AWKS = new Set(['awk', 'gawk', 'mawk', 'nawk', 'sed', 'perl'])

/** ps kept to a process, its parent or its session (`ps -o pid= --ppid 42`) lists no strangers. */
const psLimited = (args: readonly string[]): boolean =>
  args.some((arg) => /^-[A-Za-z]*[pgs]\d*$|^--(pid|ppid|sid|group)(=|$)/.test(arg))

/** Whether the commands process ids come from find processes by name. */
function findsByName(from: readonly SimpleCommand[]): boolean {
  const filters = from.some(
    ({ name, args }) =>
      GREPS.has(name.toLowerCase()) ||
      (AWKS.has(name) && args.some((arg) => /\/[^/]*[A-Za-z][^/]*\//.test(arg)))
  )
  return from.some(({ name, args, container }) => {
    if (container) {
      return false
    }
    if (name === 'pgrep') {
      return !pkillLimited(args)
    }
    if (name === 'ps') {
      return args.some((arg) => /^-C./.test(arg) || arg === '-C') || (filters && !psLimited(args))
    }
    if (name === 'lsof') {
      return (
        args.some((arg) => /^-[atnPlw]*c/.test(arg)) && !args.some((arg) => /^-[a-z]*i/.test(arg))
      )
    }
    return (
      name === 'pidof' ||
      (name === 'tasklist' && filters) ||
      (/^(get-process|gps)$/i.test(name) && !args.some((arg) => /^-id(:|$)/i.test(arg)))
    )
  })
}

function what(call: SimpleCommand): string | null {
  const { name } = call
  // xargs adds a word the reader cannot see: a name, or the value of the option before it.
  const args = call.stdinArgs ? [...call.args, 'STDIN'] : call.args
  if (name === 'killall' && !onlyAsks(args)) {
    return 'killall stops every program of that name on this computer'
  }
  if (name === 'pkill' && !onlyAsks(args) && !pkillLimited(args)) {
    return 'pkill stops every program that matches'
  }
  if (name === 'pm2' && pm2StopsAll(args)) {
    return 'this pm2 command stops every app pm2 runs for this user'
  }
  if (name === 'fuser' && fuserKills(args)) {
    return 'fuser -k stops whatever holds that port or file'
  }
  const kills = name === 'kill' || isStopProcess(name)
  if (kills && args.some((arg) => (name === 'kill' ? KILL_BY_NAME : STOP_BY_NAME).test(arg))) {
    return args.some((arg) => /^-whatif$/i.test(arg))
      ? null
      : 'Stop-Process by name stops every program of that name on this computer'
  }
  if (kills && (args.length === 0 || !onlyAsks(args)) && findsByName(call.idsFrom ?? [])) {
    return `${name} with process ids looked up by name stops every program that matches`
  }
  if (name === 'kill' && killTargets(args).some((arg) => /^-0*1$/.test(arg))) {
    return 'kill with the target -1 stops every process of this user'
  }
  if (/^taskkill(\.exe)?$/.test(name) && taskkillByName(args)) {
    return 'taskkill by image name stops every program of that name on this computer'
  }
  return null
}

/** The refusal for a command that stops processes by name, or all of them; null for any other. */
export function stopProcessesVerdict(call: SimpleCommand): CommandGuardVerdict | null {
  // Inside a container only the container's own processes are seen.
  const found = call.container ? null : what(call)
  return found
    ? {
        allowed: false,
        rule: 'stop-other-processes',
        reason: `${found}: the user's own servers, other agents and Orca can be among them. ${HINT}`
      }
    : null
}
