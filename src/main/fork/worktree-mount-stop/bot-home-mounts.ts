// BAD-2117 (FORK.md "A workspace delete stops at a mounted disk"): a bot's or group's home folder is
// asked for mounted disks before any part of the bot goes, and again right before the folder does.
import { assertBotOwnsHome, type BotHomeFilesystem } from '../../bots/workspaces/bot-home'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import { forkMountReader } from './worktree-mount-stop'

/** An invalid argument, so the window shows the reason in its words. */
export class ForkBotHomeMountRefusal extends InvalidArgumentError {}

/** Refuses when a disk is mounted in the folder, or is the folder; also when that cannot be read. */
export async function forkRefuseBotHomeMounts(folder: string): Promise<void> {
  const mounts = await forkMountReader()(folder).catch((error: Error) => {
    throw new ForkBotHomeMountRefusal(error.message)
  })
  if (mounts.length > 0) {
    throw new ForkBotHomeMountRefusal(
      `Refusing to delete ${folder}: something is mounted there (${mounts.join(', ')}). Its files live on another disk or folder and would be deleted too. Unmount it, then delete again.`
    )
  }
}

/** Upstream's owner check, then the mounts, before a delete that takes the folder starts. */
export async function forkAssertBotHomeDeletable(
  fs: BotHomeFilesystem,
  folder: string,
  botId: string
): Promise<void> {
  await assertBotOwnsHome(fs, folder, botId)
  await forkRefuseBotHomeMounts(folder)
}

/** The folder's delete, asked again: a disk may be mounted while the bot's workspace stops. */
export async function forkRemoveBotHome(
  fs: BotHomeFilesystem,
  folder: string,
  botId: string
): Promise<void> {
  await forkAssertBotHomeDeletable(fs, folder, botId)
  await fs.removeTree(folder)
}
