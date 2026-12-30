/**
 * Local unsaved-work draft facade for the Authoring view.
 * Delegates serialization, validation and storage to
 * core/state/draft-store.mjs (Single Draft Store SSOT).
 */

export {
    AUTHOR_DRAFT_VERSION as DRAFT_VERSION,
    AUTHOR_DRAFT_PREFIX as DRAFT_PREFIX,
    MAX_DRAFT_RAW_BYTES,
    authorDraftTarget as draftTarget,
    authorDraftKey as draftKey,
    serializeAuthorDraft as serializeDraft,
    parseAuthorDraft as parseDraft,
    readAuthorDraft as readDraft,
    writeAuthorDraft as writeDraft,
    clearAuthorDraft as clearDraft,
} from '../../core/state/draft-store.mjs';
