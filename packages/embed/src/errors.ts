/** An editor refused or failed for a reason the page can act on; `code` names it. */
export class EmbedError extends Error {
  constructor(
    /**
     * `conflict`: see `EmbedConflictError`; `unsupported`: the kit does not offer it (drafts);
     * `read-only`: the person may not do it; `no-draft`: there is no draft to merge or discard;
     * `unsupported-file` (`KitionViewer.mount`, EM32): no listed kit opens the file;
     * `not-found`, `template-unsupported`, `template-invalid` (`mount` with `template`, EM35): the
     * page's `templates` does not know the id, the kit does not instantiate the template's format,
     * or the template does not read.
     */
    readonly code: 'conflict' | 'unsupported' | 'read-only' | 'no-draft' | 'unsupported-file' | 'not-found' | 'template-unsupported' | 'template-invalid',
    message: string,
  ) {
    super(message)
    this.name = 'EmbedError'
  }
}

/** A write refused because the file changed since the editor read it (its version moved on). */
export class EmbedConflictError extends EmbedError {
  constructor(readonly fileId: string, readonly currentVersion: string | null = null) {
    super('conflict', `${fileId} changed elsewhere since it was opened`)
    this.name = 'EmbedConflictError'
  }
}
