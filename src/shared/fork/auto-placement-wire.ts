// Auto placement (FORK.md, SLRM-2266): the fork.placement.* RPC contract shared by the CLI and the
// host that answers.
import { z } from 'zod'
import type { ForkMachineLoad, ForkPlacementPick } from './auto-placement'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Most machines one pick may name. */
export const FORK_PLACEMENT_MAX_HOSTS = 64

/** Each machine's probe gets this long; a slower machine counts as unreachable. */
export const FORK_PLACEMENT_PROBE_TIMEOUT_MS = 2_500

const Repo = lazyZodSchema(() => z.string().min(1).max(4096))

const Project = lazyZodSchema(() => z.string().min(1).max(4096))

/** One machine's own load; with `repo`, also whether that repo selector resolves there, and with
 *  `project`, whether that project has a ready setup on the machine itself. */
export const ForkPlacementLoadParams = lazyZodSchema(() =>
  z.object({
    repo: Repo.optional(),
    project: Project.optional(),
    /** With `project` (SLRM-2312): also say whether this machine could clone it (`canSetUp`). */
    setupMissing: z.boolean().optional()
  })
)

export type ForkPlacementLoadResult = {
  load: ForkMachineLoad
  repoFound?: boolean
  projectReady?: boolean
  /** The project is not set up here, but this machine can set it up on demand (SLRM-2312). */
  canSetUp?: boolean
}

export const ForkPlacementPickParams = lazyZodSchema(() =>
  z.object({
    /** Machines to consider ('local', 'runtime:<id>'); unset is this machine and every paired server. */
    hosts: z.array(z.string().min(1).max(512)).max(FORK_PLACEMENT_MAX_HOSTS).optional(),
    /** Only machines where this repo selector resolves. */
    repo: Repo.optional(),
    /** Only machines where this project has a ready setup. Every paired server is asked about its
     *  own setups; machines in `hosts` are already known to be set up (the caller's own list). */
    project: Project.optional(),
    /** Asked because no machine was named: answers `{ off: true }` unless the setting is on. */
    unnamed: z.boolean().optional(),
    /** With `project` (SLRM-2312): a paired server that lacks the project but can clone it counts,
     *  marked `needsSetup`. */
    setupMissing: z.boolean().optional()
  })
)

export type ForkPlacementPickResult = ({ off?: false } & ForkPlacementPick) | { off: true }
