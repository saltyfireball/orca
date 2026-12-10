// Command guards (FORK.md, BAD-1578): the option tables of the command runners the shell reader
// looks through besides the argument wrappers of BAD-1442, each taken from the tool's own getopt
// string (util-linux taskset, chrt, setpriv and script; numactl; strace; ltrace; systemd-run;
// procps watch; GNU parallel's common options). An option outside a table makes the command unread.

import type { WrapperOptions } from './command-guards-wrapper-options'

const GNU = 'help version'

export const RUNNER_OPTIONS: Record<string, WrapperOptions> = {
  taskset: { flags: 'apchV', long: `all-tasks pid cpu-list ${GNU}` },
  chrt: {
    flags: 'abdefiphmoOrRGvV',
    values: 'DPTUX',
    long:
      'all-tasks batch deadline deadline-overrun ext fifo idle pid max other rr reset-on-fork ' +
      `reclaim-grub verbose ${GNU}`,
    longValues: 'clamp-min clamp-max sched-runtime sched-period sched-deadline'
  },
  numactl: {
    flags: 'abdDHlstTuV',
    values: 'cCfiILmMNopPSw',
    long:
      'all balancing dump dump-nodes hardware localalloc show strict touch huge cpu-compress ' +
      'verify version',
    longValues:
      'interleave weighted-interleave preferred preferred-many cpubind cpunodebind physcpubind ' +
      'membind shm file offset length shmmode shmid'
  },
  setpriv: {
    flags: 'dhV',
    long:
      'dump nnp no-new-privs list-caps clear-groups keep-groups init-groups landlock-support ' +
      `list-landlock-access reset-env ${GNU}`,
    longValues:
      'inh-caps ambient-caps ruid euid rgid egid reuid regid groups bounding-set securebits ' +
      'pdeathsig ptracer selinux-label apparmor-profile landlock-access landlock-rule ' +
      'list-landlock-rights seccomp-filter'
  },
  // Long options with an optional value sit in `long`: only `--name=value` carries one.
  strace: {
    flags: 'AcCdDfFhiknNqrtTvVwxyYzZ',
    values: 'abeEIoOpPsSuUX',
    long:
      'output-append-mode summary-only summary debug follow-forks output-separately ' +
      'instruction-pointer kill-on-exit syscall-number arg-names no-abbrev summary-wall-clock ' +
      'pidns-translation successful-only failed-only failing-only seccomp-bpf always-show-pid ' +
      'daemonize daemonised daemonized stack-trace stack-traces relative-timestamps ' +
      'absolute-timestamps timestamps syscall-times strings-in-hex tips hyperlink namespace ' +
      `quiet silent silence decode-fds secontext ${GNU}`,
    longValues:
      'columns detach-on env interruptible stack-trace-frame-limit syscall-limit output ' +
      'summary-syscall-overhead attach trace-path string-limit summary-sort-by user ' +
      'summary-columns const-print-style argv0 color trace trace-fds abbrev verbose raw signals ' +
      'status read write fault inject kvm decode-pids'
  },
  ltrace: {
    flags: 'bCcfhiLrStTV',
    values: 'aADeFlnopsuwx',
    long: `demangle no-signals ${GNU}`,
    longValues: 'align config debug indent library output where'
  },
  'systemd-run': {
    flags: 'dGhPqrRStTv',
    values: 'CEHMpu',
    long:
      'user system scope slice-inherit no-block remain-after-exit wait send-sighup same-dir ' +
      'same-root-dir tty pty pty-late pipe quiet verbose collect shell ignore-failure no-pager ' +
      `no-ask-password on-timezone-change on-clock-change ${GNU}`,
    longValues:
      'host machine capsule unit property description slice expand-environment service-type ' +
      'uid gid nice working-directory root-directory setenv output json job-mode background ' +
      'path-property socket-property on-active on-boot on-startup on-unit-active ' +
      'on-unit-inactive on-calendar timer-property'
  },
  watch: {
    flags: 'bCcefghprtwvx',
    values: 'nqs',
    optional: 'd',
    long:
      'color no-color differences help beep errexit follow chgexit exec precise no-rerun ' +
      'no-title no-wrap version',
    longValues: 'interval equexit shotsdir'
  },
  // util-linux script and BSD/macOS script; -t takes BSD's value word.
  script: {
    flags: 'adeFfhkpqrV',
    values: 'BcEImOoTt',
    long: `append return flush force quiet timing ${GNU}`,
    longValues: 'command echo log-in log-out log-io log-timing logging-format output-limit'
  },
  // GNU parallel's common options; any other one leaves the command unread.
  parallel: {
    flags: '0gkmqrtuvX',
    values: 'aCdEIjLnNS',
    long:
      'keep-order quote verbose ungroup xargs null tag line-buffer lb bar progress eta dry-run ' +
      `no-run-if-empty pipe will-cite group files ${GNU}`,
    longValues:
      'jobs max-procs arg-file max-args max-lines delimiter eof colsep halt timeout delay ' +
      'retries results joblog memfree load sshlogin tagstring env workdir wd tmpdir block'
  },
  // BAD-1622: util-linux unshare, nsenter and runuser, coreutils chroot, macOS sandbox-exec, and
  // the package runners npx (npm exec), bunx and pnpm (command-guards-more-runners.ts).
  unshare: {
    flags: 'fhVmuinpCTUrc',
    values: 'RwSGl',
    long:
      'mount uts ipc net pid user cgroup time fork map-root-user map-current-user map-auto ' +
      `kill-child mount-proc keep-caps ${GNU}`,
    longValues:
      'map-user map-group map-users map-groups propagation setgroups root wd setuid setgid ' +
      'monotonic boottime load-interp'
  },
  nsenter: {
    flags: 'ahVeFZ',
    values: 'tSGW',
    optional: 'muinpCUTrw',
    long:
      'all mount uts ipc net pid cgroup user time preserve-credentials root wd env no-fork ' +
      `follow-context ${GNU}`,
    longValues: 'target setuid setgid wdns'
  },
  runuser: {
    flags: 'fhlmpPV',
    values: 'cgGsuw',
    long: `fast login preserve-environment pty ${GNU}`,
    longValues: 'command session-command group supp-group shell user whitelist-environment'
  },
  chroot: { long: `skip-chdir ${GNU}`, longValues: 'groups userspec' },
  'sandbox-exec': { values: 'fnpD' },
  // npm exec's own options and the npm config flags most often given to it.
  npx: {
    flags: 'yqs',
    values: 'cpw',
    long:
      'yes no no-install ignore-existing prefer-offline prefer-online offline quiet silent ' +
      'workspaces include-workspace-root legacy-peer-deps foreground-scripts no-audit no-fund ' +
      `${GNU}`,
    longValues: 'call package workspace loglevel registry cache userconfig prefix'
  },
  bunx: {
    values: 'p',
    long: `bun no-install verbose silent ${GNU}`,
    longValues: 'package'
  },
  // pnpm's options before `exec` or `dlx` and their own.
  pnpm: {
    flags: 'rwcs',
    values: 'FC',
    long:
      'recursive workspace-root parallel stream sequential reverse shell-mode silent ' +
      'report-summary reporter-hide-prefix no-reporter-hide-prefix aggregate-output bail ' +
      `no-bail if-present include-workspace-root ${GNU}`,
    longValues:
      'filter filter-prod dir resume-from workspace-concurrency reporter loglevel package ' +
      'allow-build'
  },
  // BAD-1674: yarn dlx's own options, fakeroot, shx (shelljs's config flags) and proot
  // (command-guards-third-runners.ts; bwrap and firejail read their options there).
  yarn: { flags: 'q', values: 'p', long: 'quiet', longValues: 'package' },
  fakeroot: {
    flags: 'uvh',
    values: 'lfisb',
    long: `unknown-is-fake unknown-is-real ${GNU}`,
    longValues: 'lib faked fd-base'
  },
  shx: { long: `silent verbose fatal noglob ${GNU}` },
  proot: {
    flags: '0Vhln',
    values: 'rbmqwvkiRSp',
    long: `root-id usage link2symlink netcoop kill-on-exit ${GNU}`,
    longValues: 'rootfs bind mount qemu pwd cwd verbose kernel-release change-id port'
  }
}
