import { useRouteHandoff } from '../navigation/route-handoff'
import { noteOpenedArtifact } from '../fork/artifact-share-host/artifact-share-host'
import { artifactHref, type MobileArtifact } from './artifact-list'

export function useOpenArtifact(): {
  open: (item: MobileArtifact) => void
  /** False where a tap leaves for the browser. */
  opensHere: boolean
} {
  const router = useRouteHandoff()
  return {
    open: (item) => {
      noteOpenedArtifact(item.shareUrl)
      router.push(artifactHref(item))
    },
    opensHere: true
  }
}
