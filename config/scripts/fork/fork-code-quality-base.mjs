// BAD-1638: in the fork, `origin` is upstream, so merge-base(origin/main, HEAD) is far back and the
// changed-lines gate scans the whole fork diff. The fork's own main is the base a fork branch's
// changes are measured from. A clone with no `fork/main` ref skips it and keeps upstream's order.
export const FORK_CODE_QUALITY_BASES = ['fork/main']
