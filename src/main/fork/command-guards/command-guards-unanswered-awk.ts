// Command guards (FORK.md, BAD-2076): the awk program of command-guards-unanswered-script.ts, for
// every POSIX awk (BWK on macOS, gawk, mawk, busybox).

// Prints why the payload's command is refused, or nothing. It sits in single quotes in the script,
// so it holds no single quote (\047) and, for the template literal here, no backtick (\140).
export const COMMAND_GUARD_UNANSWERED_AWK = String.raw`
function flag(r) { if (why == "") why = r }
function base(x) { sub(/^.*\//, "", x); return x }
function norm(p, a, b, n, i, k, s) {
  n = split(p, a, "/")
  for (i = 1; i <= n; i++) {
    if (a[i] == "..") { if (k > 0) k-- }
    else if (a[i] != "" && a[i] != ".") b[++k] = a[i]
  }
  for (i = 1; i <= k; i++) s = s "/" b[i]
  return s == "" ? "/" : s
}
function inside(p, i) {
  for (i = 1; i <= nr; i++)
    if (R[i] == "/" || p == R[i] || index(p, R[i] "/") == 1) return 1
  return 0
}
function value(n) {
  if (n in V) return V[n]
  if (n == "PWD") return cwd
  return n == "HOME" || n == "TMPDIR" ? ENVIRON[n] : ""
}
# The word with its variables filled in; empty when one is not known.
function fill(x, n, v, out) {
  if (x == "~" || substr(x, 1, 2) == "~/") x = "$HOME" substr(x, 2)
  while (match(x, /[$]([{][A-Za-z_][A-Za-z0-9_]*[}]|[A-Za-z_][A-Za-z0-9_]*)/)) {
    n = substr(x, RSTART + 1, RLENGTH - 1); gsub(/[{}]/, "", n)
    v = value(n)
    if (v == "") return ""
    out = out substr(x, 1, RSTART - 1) v
    x = substr(x, RSTART + RLENGTH)
  }
  x = out x
  return x ~ /[$]|^~/ || index(x, "\140") ? "" : x
}
function place(x) {
  x = fill(x)
  if (x == "" || x ~ /[{].*(\/|[.][.])/) return ""
  if (x !~ /^\//) { if (cwd == "") return ""; x = cwd "/" x }
  return norm(x)
}
function check(name, x, p) {
  if (x == "") return
  p = place(x)
  if (p == "") flag(name " " x ": the hook cannot tell where this path points.")
  else if (!inside(p)) flag(name " would delete " p ", which is outside the workspace " R[1] ".")
}
function push(t) {
  if (nq >= 200) flag("the command nests too deep to read.")
  else { Q[++nq] = t; QC[nq] = cwd }
}
function assign(x, known, n, v) {
  n = x; sub(/[+]?=.*/, "", n)
  v = fill(substr(x, index(x, "=") + 1))
  # Decided before V[n] is named: mawk and busybox create it first.
  if (!known || (n in V) || v ~ /[ \t\n*?{\[]/ || x ~ /^[^=]*[+]=/) v = ""
  V[n] = v
}
function run(i, j, c, x, k, fed, rec, end, known) {
  if (!nw) return
  known = before ~ /^[;\n]?$/ && dep == 0
  for (i = 1; i <= nw; i++) {
    if (W[i] ~ /^(if|then|else|elif|do|while|until|!|[{]|time)$/) known = 0
    else if (W[i] !~ /^[A-Za-z_][A-Za-z0-9_]*[+]?=/) break
  }
  if (i > nw) {
    for (i = 1; i <= nw; i++) if (index(W[i], "=")) assign(W[i], known)
    return
  }
  x = fill(W[i]); c = base(x == "" ? W[i] : x)
  if (c ~ /^(for|select|read|export|unset|declare|typeset|local|readonly|mapfile|readarray|getopts)$/) {
    for (j = i + 1; j <= nw; j++) { x = W[j]; sub(/=.*/, "", x); if (x ~ /^[A-Za-z_][A-Za-z0-9_]*$/) V[x] = "" }
    return
  }
  if (c == "eval" || c == "source" || c == ".") {
    for (k in V) V[k] = ""
    x = ""
    for (j = i + 1; j <= nw; j++) x = x W[j] " "
    if (c == "eval") push(x)
    return
  }
  if (c == "cd" || c == "pushd" || c == "popd") {
    for (j = i + 1; j <= nw && W[j] ~ /^-./; j++);
    cwd = c == "popd" || W[j] == "-" ? "" : place(j > nw ? "~" : W[j])
    return
  }
  if (c ~ /^g?(sudo|doas|env|command|builtin|exec|nohup|nice|ionice|timeout|stdbuf|setsid|xargs|parallel|caffeinate|busybox|toybox|npx|bunx|pnpm|pnpx|yarn|time)$/) {
    for (; i <= nw; i++) {
      c = base(W[i])
      if (c ~ /^g?xargs$|^parallel$/) fed = 1
      if (c ~ /^(g?rm|g?find|rimraf|g?dd|g?shred|wipefs|blkdiscard|mke2fs|mkfs.*|newfs.*|diskutil|su|(ba|z|da|k|a)?sh)$/) break
    }
    if (i > nw) return
  }
  if (c ~ /^((ba|z|da|k|a)?sh|su)$/) {
    for (j = i + 1; j <= nw; j++) {
      if (W[j] ~ /^-[A-Za-z]*c[A-Za-z]*$/) end = 1
      else if (end && W[j] !~ /^[-+]/) { push(W[j]); return }
    }
    return
  }
  if (c ~ /^(g?rm|rimraf)$/) {
    rec = c == "rimraf"
    for (j = i + 1; j <= nw; j++) {
      x = W[j]
      if (!end && x == "--") end = 1
      else if (!end && x ~ /^-./) { if (x ~ /^-[A-Za-z]*[rR]|^--r/) rec = 1 }
      else T[++k] = x
    }
    if (!rec) return
    if (fed) flag(c " would delete paths read from another command, which the hook cannot check.")
    for (j = 1; j <= k; j++) check(c, T[j])
    return
  }
  if (c ~ /^g?find$/) {
    for (j = i + 1; j <= nw; j++)
      if (W[j] == "-delete" || (W[j] ~ /^-(exec|ok)(dir)?$/ && base(W[j + 1]) ~ /^(g?rm|g?shred|unlink|rmdir|rimraf)$/)) rec = 1
    if (!rec) return
    for (j = i + 1; j <= nw && W[j] ~ /^-[HLPEXdsx]+$/; j++);
    if (j > nw || W[j] ~ /^[-(!]/) check(c, ".")
    for (; j <= nw && W[j] !~ /^[-(!]/; j++) check(c, W[j])
    return
  }
  if (c == "diskutil") {
    x = tolower(W[i + 1] " " W[i + 2])
    if (x ~ /^(erase|zero|random|secureerase|partition|reformat)|^apfs (delete|erase)/) flag("diskutil " W[i + 1] " would erase a disk or volume.")
    return
  }
  if (c ~ /^(g?dd|g?shred|wipefs|blkdiscard|mke2fs|mkfs.*|newfs.*)$/)
    for (j = i + 1; j <= nw; j++) { x = W[j]; if (c ~ /dd$/ && !sub(/^of=/, "", x)) continue; disk(c, x) }
}
function disk(name, x) {
  if (x ~ /^\/dev\/(r?disk|sd|hd|vd|xvd|nvme|mmcblk|mapper\/|dm-|md)/) flag(name " would overwrite the disk " x ".")
}
function word() {
  if (has) { if (redir) disk("a redirect", w); else W[++nw] = w; redir = 0 }
  w = ""; has = 0
}
# The word after << at i; HL is how much of the text it takes.
function here(s, i, t) {
  HT = ""
  t = substr(s, i + 2)
  if (substr(t, 1, 1) == "<" || !match(t, /^-?[ \t]*["\047\\]?[A-Za-z0-9_.-]+["\047]?/)) return 0
  HT = substr(t, 1, RLENGTH); HL = RLENGTH + 2
  HD = sub(/^-/, "", HT)
  gsub(/[ \t"\047\\]/, "", HT)
  return HT != ""
}
# Where the line that ends heredoc HT starts, reading lines from i; 0 when none does. HN follows it.
function hereEnd(s, i, n, j, l) {
  for (n = length(s); i <= n; i = HN) {
    j = index(substr(s, i), "\n")
    HN = j ? i + j : n + 1
    l = substr(s, i, HN - i); sub(/\n$/, "", l)
    if (HD) sub(/^\t+/, "", l)
    if (l == HT) return i
  }
  return 0
}
# The ) that closes the ( at i, past quotes and heredocs.
function shut(s, i, n, c, q, d, j) {
  for (n = length(s); i <= n; i++) {
    c = substr(s, i, 1)
    if (q != "\047" && c == "\\") i++
    else if (q != "") { if (c == q) q = "" }
    else if (c == "\"" || c == "\047") q = c
    else if (c == "(") d++
    else if (c == ")") { if (--d == 0) return i }
    else if (c == "<" && substr(s, i, 2) == "<<" && here(s, i)) {
      j = index(substr(s, i), "\n")
      if (j && hereEnd(s, i + j)) i = HN - 1
    }
  }
  return n + 1
}
function lex(s, n, i, j, c, e, q, nh, h, line, code) {
  n = length(s); i = line = 1
  nw = has = redir = dep = 0; w = before = ""
  while (i <= n && why == "") {
    c = substr(s, i, 1); e = substr(s, i + 1, 1)
    if (q == "\047") { if (c == q) q = ""; else w = w c; i++ }
    else if (c == "\\") {
      if (e != "\n") { w = w (q != "" && e !~ /["\\$]/ && e != "\140" ? c : "") e; has = 1 }
      i += 2
    }
    else if (c == "\140") {
      j = index(substr(s, i + 1), c); if (!j) j = n
      push(substr(s, i + 1, j - 1)); w = w c; has = 1; i += j + 1
    }
    else if (c == "$" && e == "(") {
      j = shut(s, i + 1)
      push(substr(s, i + 2, j - i - 2)); w = w "$()"; has = 1; i = j + 1
    }
    else if (q != "") { if (c == q) q = ""; else w = w c; i++ }
    else if (c == "\"" || c == "\047") { q = c; has = 1; i++ }
    else if (c == " " || c == "\t") { word(); i++ }
    else if (c == "#" && !has) { j = index(substr(s, i), "\n"); i = j ? i + j - 1 : n + 1 }
    else if (c == "<" && e == "<" && here(s, i)) {
      if (w ~ /^[0-9]+$/) has = 0
      word(); H[++nh] = HT; HS[nh] = HD; i += HL
    }
    else if (c == "<" || c == ">") {
      if (w ~ /^[0-9]+$/) has = 0
      word()
      while (substr(s, i, 1) ~ /[<>&|]/) i++
      redir = 1
    }
    else if (c ~ /[;&|()\n]/) {
      word(); redir = 0; run(); nw = 0
      before = c == e ? c e : c
      if (c == "(") { D[++dep] = cwd; before = c }
      else if (c == ")") { if (dep > 0) cwd = D[dep--]; before = c }
      else if (c == "\n") before = c
      i += length(before)
      if (c == "\n") {
        code = substr(s, line, i - line - 1) ~ /(^|[ \t;|&(\/])(ba|z|da|k|a)?sh([ \t;|&)<]|$)/
        for (h = 1; h <= nh; h++) {
          HT = H[h]; HD = HS[h]; j = hereEnd(s, i)
          if (!j) break
          if (code) push(substr(s, i, j - i))
          i = HN
        }
        nh = 0; line = i
      }
    }
    else { w = w c; has = 1; i++ }
  }
  word(); run()
}
# A string field of the payload, unescaped. An unescaped "key": is only ever a key.
function field(key, t, out, j, e, h, i) {
  if (!match($0, "\"" key "\"[ \t\n]*:[ \t\n]*\"")) return ""
  t = substr($0, RSTART + RLENGTH)
  match(t, /^([^"\\]|\\.)*/)
  t = substr(t, 1, RLENGTH)
  while (j = index(t, "\\")) {
    e = substr(t, j + 1, 1); out = out substr(t, 1, j - 1); t = substr(t, j + 2)
    if (e == "n") e = "\n"
    else if (e == "t") e = "\t"
    else if (e ~ /[rbf]/) e = " "
    else if (e == "u") {
      h = 0
      for (i = 1; i <= 4; i++) h = h * 16 + index("123456789abcdef", tolower(substr(t, i, 1)))
      t = substr(t, 5); e = h > 0 && h < 128 ? sprintf("%c", h) : "?"
    }
    out = out e
  }
  return out t
}
BEGIN { RS = "\001" }
NR == 1 {
  cwd = field("cwd")
  id = ENVIRON["ORCA_WORKTREE_ID"]; at = index(id, "::")
  if (at) { root = substr(id, at + 2); sub(/::workspace:[0-9a-f-]+$/, "", root) }
  if (root !~ /^\//) root = ENVIRON["ORCA_WORKSPACE_ROOT"]
  if (root !~ /^\//) root = ENVIRON["CLAUDE_PROJECT_DIR"]
  if (root !~ /^\//) root = cwd
  R[nr = 1] = norm(root)
  RS = "\n"
  while ((getline line < ENVIRON["ORCA_GUARD_FILE"]) > 0) {
    told = 1
    if (line == "off" || (at && line == "allow " substr(id, 1, at - 1))) exit
    if (index(line, "root /") == 1) R[++nr] = norm(substr(line, 6))
  }
  if (!told) {
    R[++nr] = "/tmp"; R[++nr] = "/private/tmp"; R[++nr] = "/var/tmp"
    if (ENVIRON["TMPDIR"] ~ /^\/./) R[++nr] = norm(ENVIRON["TMPDIR"])
  }
  push(field("command"))
  for (at = 1; at <= nq && why == ""; at++) { cwd = QC[at]; lex(Q[at]) }
  gsub(/[^A-Za-z0-9 _.\/:@%+=,~$*(){}-]/, "?", why)
  print substr(why, 1, 400)
}`
