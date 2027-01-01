#!/usr/bin/env python3
"""BAD-2347: runs a command that cannot write in one folder (preflight-home.mjs, Linux only).

    read-only-home.py HOME [WRITABLE ...] -- COMMAND [ARG ...]

Landlock (Linux 6.2 or later, no root): every folder stays writable but HOME, and in HOME the
WRITABLE folders do too. Reading is not limited. A mount namespace would do the same but maps every
other user and group to nobody, and sshd then cannot open a terminal. Node has no call for it.
"""

import ctypes
import os
import stat
import sys

CREATE_RULESET, ADD_RULE, RESTRICT_SELF = 444, 445, 446
PR_SET_NO_NEW_PRIVS = 38
# linux/landlock.h: WRITE_FILE and TRUNCATE apply to a file; REMOVE_*, MAKE_* and REFER to a folder.
FILE_RIGHTS = 1 << 1 | 1 << 14
WRITE_RIGHTS = FILE_RIGHTS | sum(1 << bit for bit in range(4, 14))

libc = ctypes.CDLL(None, use_errno=True)


class Ruleset(ctypes.Structure):
    _fields_ = [("handled_access_fs", ctypes.c_uint64)]


class PathRule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int32)]


def call(name, number, *args):
    result = libc.syscall(ctypes.c_long(number), *args)
    if result < 0:
        raise OSError(ctypes.get_errno(), f"{name}: {os.strerror(ctypes.get_errno())}")
    return result


def outside(home):
    """Everything beside `home` and beside each folder above it."""
    while home != "/":
        parent = os.path.dirname(home)
        for entry in os.scandir(parent):
            if entry.path != home:
                yield entry.path
        home = parent


def allow_writes(ruleset, path):
    try:
        fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    except OSError:
        return  # A broken link or a folder this account cannot reach: nothing to allow.
    try:
        folder = stat.S_ISDIR(os.fstat(fd).st_mode)
        rule = PathRule(WRITE_RIGHTS if folder else FILE_RIGHTS, fd)
        call("landlock_add_rule", ADD_RULE, ruleset, 1, ctypes.byref(rule), 0)
    finally:
        os.close(fd)


def main(argv):
    split = argv.index("--")
    home, *writable = (os.path.realpath(path) for path in argv[:split])
    version = call("landlock", CREATE_RULESET, None, ctypes.c_size_t(0), 1)
    if version < 3:
        raise OSError(f"landlock version {version} is too old (Linux 6.2 or later has 3)")
    rules = Ruleset(WRITE_RIGHTS)
    size = ctypes.c_size_t(ctypes.sizeof(rules))
    ruleset = call("landlock_create_ruleset", CREATE_RULESET, ctypes.byref(rules), size, 0)
    for path in [*outside(home), *writable]:
        allow_writes(ruleset, path)
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_NO_NEW_PRIVS)")
    call("landlock_restrict_self", RESTRICT_SELF, ruleset, 0)
    os.close(ruleset)
    os.execvp(argv[split + 1], argv[split + 1 :])


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except OSError as error:
        sys.exit(f"read-only-home: {error}")
