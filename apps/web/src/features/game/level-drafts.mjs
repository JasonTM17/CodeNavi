/**
 * Scoped local draft facade for Game levels (System Design, Algorithm/SQL,
 * and Pattern). Delegates all persistence and key scoping to
 * core/state/draft-store.mjs (Single Draft Store SSOT), including durable
 * patternDrafts persistence (GAP-PDRAFT).
 */

export {
    CODE_MODES,
    gameDraftKey,
    gameCodeDraftKey,
    gamePatternDraftKey,
    readGameDraft,
    writeGameDraft,
    removeGameDraft,
    createGameDraftController as createLevelDrafts,
} from '../../core/state/draft-store.mjs';
