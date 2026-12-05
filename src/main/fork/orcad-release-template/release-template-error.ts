// BAD-1473
/** The release template could not be fetched: unlike a missing template, a later try may work. */
export class ReleaseOrcadTemplateFetchError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ReleaseOrcadTemplateFetchError'
  }
}
