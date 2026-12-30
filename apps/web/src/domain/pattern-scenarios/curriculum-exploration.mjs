/**
 * Pure browser-safe curriculum exploration model for Phase 69 (items 2 and 3 domain rules).
 *
 * - Zero module imports, zero node:* builtins, zero DOM / localStorage / fetch access.
 * - Explanation-before-name gate: before a non-trivial, deterministic-rubric justification
 *   passes, neither state nor pre-reveal view model carries patternName / patternId /
 *   correctOptionId / expectedForceTag. View model pre-reveal also omits raw justificationDraft
 *   text (exposes justificationLength only), so even a learner-typed guess string is not
 *   echoed back into the serialized pre-reveal view model.
 * - Justification grading is rule-based and deterministic (rule-based-deterministic-not-llm),
 *   NOT an LLM grader and NOT a human comprehension study (human study is NOT_RUN).
 * - Draft persistence uses the exact scoped gameCodeDraftKey format convention from
 *   level-view.mjs (raw draft text stored under the code key, durable metadata JSON under a
 *   derived meta key). Transient runInFlight state is never persisted nor restored.
 */

const MAX_DRAFT_CHARS = 200000;
const MAX_JUSTIFICATION_CHARS = 4000;


function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (value && typeof value === 'object') {
        for (const v of Object.values(value)) deepFreeze(v);
        return Object.freeze(value);
    }
    return value;
}

import { JUSTIFICATION_RUBRIC, JUSTIFICATION_CODES, PATTERN_CURRICULUM_STEPS, CROSS_DOMAIN_SCENARIOS } from './curriculum-scenarios-data.mjs';
export { JUSTIFICATION_RUBRIC, JUSTIFICATION_CODES, PATTERN_CURRICULUM_STEPS, CROSS_DOMAIN_SCENARIOS };

const SCENARIO_BY_ID = new Map(CROSS_DOMAIN_SCENARIOS.map((s) => [s.scenarioId, s]));

export function getCrossDomainScenario(scenarioId) {
    return SCENARIO_BY_ID.get(scenarioId) || null;
}

function cloneSession(state) {
    return { ...state, hintTiers: [...state.hintTiers] };
}

function failure(state, code) {
    return { ok: false, code, state: cloneSession(state) };
}

function scenarioOrThrow(scenarioId) {
    const scenario = SCENARIO_BY_ID.get(scenarioId);
    if (!scenario) throw new RangeError(`Unknown cross-domain scenarioId: ${String(scenarioId)}`);
    return scenario;
}

export function createCurriculumSession(options = {}) {
    const scenario = scenarioOrThrow(options.scenarioId || CROSS_DOMAIN_SCENARIOS[0].scenarioId);
    const levelId = options.levelId !== undefined && options.levelId !== null ? String(options.levelId) : '62';
    const revisionId = options.revisionId !== undefined && options.revisionId !== null ? String(options.revisionId) : 'unknown';
    const runtimeId = typeof options.runtimeId === 'string' && options.runtimeId ? options.runtimeId : 'javascript';
    const draftText = String(options.draftText ?? '').slice(0, MAX_DRAFT_CHARS);
    return {
        schemaVersion: 1,
        scenarioId: scenario.scenarioId,
        levelId,
        revisionId,
        runtimeId,
        stepId: PATTERN_CURRICULUM_STEPS[0],
        draftText,
        hintTiers: [],
        selectedOptionId: null,
        selectedForceTag: null,
        justificationDraft: '',
        justificationAccepted: false,
        patternNameVisible: false,
        patternName: null,
        revealedLabel: null,
        lastRejectionCode: null,
        lastChoiceCorrect: null,
        runInFlight: false,
    };
}

export function selectCurriculumOption(state, optionId) {
    const scenario = scenarioOrThrow(state.scenarioId);
    if (!scenario.options.some((o) => o.optionId === optionId)) {
        return failure(state, JUSTIFICATION_CODES.OPTION_NOT_IN_SCENARIO);
    }
    const next = cloneSession(state);
    next.selectedOptionId = optionId;
    if (next.justificationAccepted) {
        next.lastChoiceCorrect = optionId === scenario.correctOptionId;
    }
    return { ok: true, code: 'CURRICULUM_OPTION_SELECTED', state: next };
}

export function selectCurriculumForceTag(state, forceTag) {
    const scenario = scenarioOrThrow(state.scenarioId);
    if (!scenario.forceTagOptions.some((f) => f.tag === forceTag)) {
        return failure(state, JUSTIFICATION_CODES.FORCE_TAG_NOT_IN_SCENARIO);
    }
    const next = cloneSession(state);
    next.selectedForceTag = forceTag;
    return { ok: true, code: 'CURRICULUM_FORCE_TAG_SELECTED', state: next };
}

export function updateCurriculumJustification(state, text) {
    const next = cloneSession(state);
    next.justificationDraft = String(text ?? '').slice(0, MAX_JUSTIFICATION_CHARS);
    return { ok: true, code: 'CURRICULUM_JUSTIFICATION_UPDATED', state: next };
}

export function updateCurriculumDraft(state, draftText) {
    const next = cloneSession(state);
    next.draftText = String(draftText ?? '').slice(0, MAX_DRAFT_CHARS);
    return { ok: true, code: 'CURRICULUM_DRAFT_UPDATED', state: next };
}

export function moveCurriculumStep(state, stepId) {
    if (!PATTERN_CURRICULUM_STEPS.includes(stepId)) {
        return failure(state, JUSTIFICATION_CODES.STEP_UNKNOWN);
    }
    const next = cloneSession(state);
    next.stepId = stepId;
    return { ok: true, code: 'CURRICULUM_STEP_CHANGED', state: next };
}

/**
 * Applies opened hint tiers against the real HINT_TIERS list injected by caller
 * (from hint-panel.mjs HINT_TIERS in tests/DOM). Domain module invents no tier names.
 */
export function applyCurriculumHintTiers(state, openedTiers, knownHintTiers) {
    if (!Array.isArray(knownHintTiers) || knownHintTiers.length === 0) {
        throw new TypeError('knownHintTiers array from real hint domain is required');
    }
    const requested = new Set(Array.isArray(openedTiers) ? openedTiers : []);
    const next = cloneSession(state);
    next.hintTiers = knownHintTiers.filter((t) => requested.has(t));
    return { ok: true, code: 'CURRICULUM_HINT_TIERS_APPLIED', state: next };
}

function normalizeLetters(text) {
    return String(text).normalize('NFC').match(/[\p{L}\p{N}]/gu) || [];
}

function escapeRegExpLocal(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nameOnlyAnalysis(text, scenario) {
    let stripped = String(text);
    const names = [...new Set([scenario.patternName, scenario.basePatternName].filter(Boolean))].sort((a, b) => b.length - a.length);
    const lowerText = String(text).toLowerCase();
    const mentionsPatternName = names.some((n) => lowerText.includes(n.toLowerCase()));
    for (const name of names) {
        stripped = stripped.replace(new RegExp(escapeRegExpLocal(name), 'gi'), ' ');
    }
    stripped = stripped.replace(/(?<![\p{L}\p{N}])(?:pattern|design|mẫu|thiết\s+kế|tôi\s+chọn|tôi|chọn|là|sử\s+dụng|dùng)(?![\p{L}\p{N}])/giu, ' ');
    const residualLetters = normalizeLetters(stripped).length;
    return { mentionsPatternName, residualLetters, isNameOnly: mentionsPatternName && residualLetters < JUSTIFICATION_RUBRIC.minNonNameLetters };
}

function countWords(text) {
    const tokens = String(text).trim().split(/\s+/).filter((tok) => normalizeLetters(tok).length > 0);
    return tokens.length;
}

/**
 * Deterministic rule-based justification rubric. Returns { accepted, code } without mutating input.
 */
export function evaluateJustificationRubric(scenarioOrId, { justification, forceTag, optionId } = {}) {
    const scenario = typeof scenarioOrId === 'string' ? scenarioOrThrow(scenarioOrId) : scenarioOrId;
    if (!scenario) throw new TypeError('evaluateJustificationRubric requires a scenario');

    if (justification === undefined || justification === null || justification === '') {
        return { accepted: false, code: JUSTIFICATION_CODES.EMPTY };
    }
    const trimmed = String(justification).trim();
    if (trimmed.length === 0) {
        return { accepted: false, code: JUSTIFICATION_CODES.WHITESPACE_ONLY };
    }
    if (nameOnlyAnalysis(trimmed, scenario).isNameOnly) {
        return { accepted: false, code: JUSTIFICATION_CODES.PATTERN_NAME_ONLY };
    }
    if (trimmed.length < JUSTIFICATION_RUBRIC.minSubstanceChars || countWords(trimmed) < JUSTIFICATION_RUBRIC.minWords) {
        return { accepted: false, code: JUSTIFICATION_CODES.TOO_SHORT };
    }
    const knownForceTags = scenario.forceTagOptions.map((f) => f.tag);
    if (typeof forceTag !== 'string' || !knownForceTags.includes(forceTag)) {
        return { accepted: false, code: JUSTIFICATION_CODES.FORCE_TAG_REQUIRED };
    }
    if (forceTag !== scenario.expectedForceTag) {
        return { accepted: false, code: JUSTIFICATION_CODES.FORCE_TAG_MISMATCH };
    }
    if (typeof optionId !== 'string' || !optionId) {
        return { accepted: false, code: JUSTIFICATION_CODES.OPTION_REQUIRED };
    }
    if (!scenario.options.some((o) => o.optionId === optionId)) {
        return { accepted: false, code: JUSTIFICATION_CODES.OPTION_UNKNOWN };
    }
    return { accepted: true, code: JUSTIFICATION_CODES.ACCEPTED };
}

export function submitCurriculumJustification(state, overrides = {}) {
    const scenario = scenarioOrThrow(state.scenarioId);
    const justification = overrides.justification !== undefined ? overrides.justification : state.justificationDraft;
    const forceTag = overrides.forceTag !== undefined ? overrides.forceTag : state.selectedForceTag;
    const optionId = overrides.optionId !== undefined ? overrides.optionId : state.selectedOptionId;
    const rubric = evaluateJustificationRubric(scenario, { justification, forceTag, optionId });

    const next = cloneSession(state);
    if (justification !== undefined && justification !== null) {
        next.justificationDraft = String(justification).slice(0, MAX_JUSTIFICATION_CHARS);
    }
    if (forceTag !== undefined && forceTag !== null) next.selectedForceTag = forceTag;
    if (optionId !== undefined && optionId !== null) next.selectedOptionId = optionId;

    if (!rubric.accepted) {
        next.lastRejectionCode = rubric.code;
        // A failed attempt can never reveal a name before acceptance.
        if (!next.justificationAccepted) {
            next.patternNameVisible = false;
            next.patternName = null;
            next.revealedLabel = null;
        }
        return { ok: false, code: rubric.code, state: next };
    }

    const choiceCorrect = optionId === scenario.correctOptionId;
    const chosenOption = scenario.options.find((o) => o.optionId === optionId);
    next.justificationAccepted = true;
    next.patternNameVisible = true;
    next.patternName = scenario.patternName;
    next.revealedLabel = scenario.revealLabel;
    next.lastRejectionCode = null;
    next.lastChoiceCorrect = choiceCorrect;
    return {
        ok: true,
        code: JUSTIFICATION_CODES.ACCEPTED,
        patternName: next.patternName,
        revealedLabel: next.revealedLabel,
        choiceCorrect,
        mismatchReasonVi: choiceCorrect ? null : chosenOption?.mismatchReasonVi ?? null,
        state: next,
    };
}

/** Explicit attempt to reveal the answer label before justification passes. */
export function revealCurriculumPatternName(state) {
    const scenario = scenarioOrThrow(state.scenarioId);
    if (!state.justificationAccepted) {
        return {
            ok: false,
            code: JUSTIFICATION_CODES.REVEAL_BLOCKED,
            patternName: null,
            state: {
                ...cloneSession(state),
                patternNameVisible: false,
                patternName: null,
                revealedLabel: null,
                lastRejectionCode: JUSTIFICATION_CODES.REVEAL_BLOCKED,
            },
        };
    }
    const next = cloneSession(state);
    next.patternNameVisible = true;
    next.patternName = scenario.patternName;
    next.revealedLabel = scenario.revealLabel;
    next.lastRejectionCode = null;
    return {
        ok: true,
        code: JUSTIFICATION_CODES.REVEALED,
        patternName: next.patternName,
        revealedLabel: next.revealedLabel,
        state: next,
    };
}

/**
 * View model serialized for UI rendering.
 * Pre-reveal: patternNameVisible=false, patternName=null, revealedLabel=null, and NO answer
 * metadata (correctOptionId / expectedForceTag / isCorrect / forceRationaleVi) and NO raw
 * justificationDraft string. Post-reveal includes answer and choice feedback.
 */
export function buildCurriculumViewModel(state) {
    const scenario = scenarioOrThrow(state.scenarioId);
    const revealed = Boolean(state.justificationAccepted && state.patternNameVisible);
    const base = {
        scenarioId: scenario.scenarioId,
        domainTag: scenario.domainTag,
        domainLabelVi: scenario.domainLabelVi,
        revealKind: scenario.revealKind,
        promptVi: scenario.promptVi,
        patternNameVisible: revealed,
        patternName: revealed ? scenario.patternName : null,
        revealedLabel: revealed ? scenario.revealLabel : null,
        justificationAccepted: revealed,
        stepId: state.stepId,
        selectedOptionId: state.selectedOptionId,
        selectedForceTag: state.selectedForceTag,
        hintTiers: [...state.hintTiers],
        draftLength: state.draftText.length,
        justificationLength: state.justificationDraft.length,
        lastRejectionCode: state.lastRejectionCode,
    };
    if (!revealed) {
        return {
            ...base,
            justificationAccepted: false,
            options: scenario.options.map((o) => ({
                optionId: o.optionId,
                labelVi: o.labelVi,
                responsibilityVi: o.responsibilityVi,
            })),
            forceTagOptions: scenario.forceTagOptions.map((f) => ({ tag: f.tag, labelVi: f.labelVi })),
        };
    }
    const chosen = scenario.options.find((o) => o.optionId === state.selectedOptionId) || null;
    const choiceCorrect = state.selectedOptionId === scenario.correctOptionId;
    return {
        ...base,
        justificationAccepted: true,
        correctOptionId: scenario.correctOptionId,
        expectedForceTag: scenario.expectedForceTag,
        choiceCorrect,
        mismatchReasonVi: choiceCorrect ? null : chosen?.mismatchReasonVi ?? null,
        forceRationaleVi: scenario.forceRationaleVi,
        options: scenario.options.map((o) => ({
            optionId: o.optionId,
            labelVi: o.labelVi,
            responsibilityVi: o.responsibilityVi,
            isCorrect: o.optionId === scenario.correctOptionId,
            isSelected: o.optionId === state.selectedOptionId,
            mismatchReasonVi: o.mismatchReasonVi,
        })),
        forceTagOptions: scenario.forceTagOptions.map((f) => ({ tag: f.tag, labelVi: f.labelVi })),
    };
}

export function checkResponsibilityMapping(scenarioId, optionId) {
    const scenario = scenarioOrThrow(scenarioId);
    const chosen = scenario.options.find((o) => o.optionId === optionId) || null;
    if (!chosen) return { ok: false, code: JUSTIFICATION_CODES.OPTION_UNKNOWN, choiceCorrect: false };
    const choiceCorrect = optionId === scenario.correctOptionId;
    return {
        ok: true,
        code: 'RESPONSIBILITY_MAPPING_EVALUATED',
        choiceCorrect,
        correctOptionId: scenario.correctOptionId,
        selectedLabelVi: chosen.labelVi,
        correctLabelVi: scenario.options.find((o) => o.optionId === scenario.correctOptionId)?.labelVi || null,
        mismatchReasonVi: choiceCorrect ? null : chosen.mismatchReasonVi,
    };
}

// --- Scoped draft persistence keys and pure hydrate/serialize (zero DOM/storage I/O) ---

function draftPart(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function encodedDraftPart(value, fallback) {
    return encodeURIComponent(draftPart(value) || fallback);
}

/** Exact key format of gameCodeDraftKey in features/game/level-view.mjs (v2 prefix). */
export function patternCodeDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    const level = draftPart(scope.levelId);
    const runtime = draftPart(scope.runtimeId);
    if (!level || !runtime) return null;
    const domainId = encodedDraftPart(scope.domainId, 'default');
    const uid = draftPart(scope.userId);
    const revision = encodedDraftPart(scope.revisionId, 'unknown');
    return `codenavi:game:code:draft:v2:domain:${domainId}:uid:${uid ? encodeURIComponent(uid) : 'guest'}:level:${encodeURIComponent(level)}:revision:${revision}:runtime:${encodeURIComponent(runtime)}`;
}

export function patternCurriculumMetaKey(scope = {}) {
    const base = patternCodeDraftKey(scope);
    return base ? `${base}:curriculum-exploration-meta` : null;
}

/**
 * Durable metadata JSON stored alongside the raw draft text key.
 * Never contains draftText (raw draft lives at patternCodeDraftKey), patternName string,
 * revealedLabel, last run result or runInFlight transient flag.
 */
export function serializeCurriculumMeta(state) {
    const durable = {
        schemaVersion: 1,
        scope: {
            levelId: state.levelId,
            revisionId: state.revisionId,
            runtimeId: state.runtimeId,
        },
        scenarioId: state.scenarioId,
        stepId: state.stepId,
        hintTiers: [...state.hintTiers],
        selectedOptionId: state.selectedOptionId,
        selectedForceTag: state.selectedForceTag,
        justificationDraft: state.justificationDraft,
        justificationAccepted: Boolean(state.justificationAccepted),
        patternNameVisible: Boolean(state.justificationAccepted && state.patternNameVisible),
    };
    return JSON.stringify(durable);
}

function normalizeHintTiers(tiers, knownHintTiers) {
    const set = new Set(Array.isArray(tiers) ? tiers : []);
    return knownHintTiers.filter((t) => set.has(t));
}

/**
 * Pure hydration from persisted strings (caller supplies localStorage strings).
 * Scope (levelId/revisionId/runtimeId) is verified against meta.scope so a draft from another
 * problem revision or runtime never merges its explanation/step state into this problem.
 */
export function hydrateCurriculumSession({
    rawDraft = null,
    metaJson = null,
    scope = {},
    starterSource = '',
    knownHintTiers,
    defaultScenarioId = CROSS_DOMAIN_SCENARIOS[0].scenarioId,
} = {}) {
    if (!Array.isArray(knownHintTiers) || knownHintTiers.length === 0) {
        throw new TypeError('knownHintTiers array from real hint domain is required');
    }
    const defaultScenario = scenarioOrThrow(defaultScenarioId);
    const levelId = scope.levelId !== undefined ? String(scope.levelId) : '62';
    const revisionId = scope.revisionId !== undefined && scope.revisionId !== null ? String(scope.revisionId) : 'unknown';
    const runtimeId = typeof scope.runtimeId === 'string' && scope.runtimeId ? scope.runtimeId : 'javascript';

    const draftRestored = typeof rawDraft === 'string';
    const baseDraft = draftRestored ? rawDraft : String(starterSource ?? '');
    let state = createCurriculumSession({
        scenarioId: defaultScenario.scenarioId,
        levelId,
        revisionId,
        runtimeId,
        draftText: baseDraft,
    });

    const summaryBase = {
        draftRestored,
        metaRestored: false,
        usedStarterFallback: !draftRestored,
        rejectionCode: null,
        scopeMatched: true,
        transientRunInFlightRestored: false,
    };

    if (metaJson === null || metaJson === undefined || metaJson === '') {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_META_ABSENT' } };
    }
    let meta;
    try {
        meta = JSON.parse(String(metaJson));
    } catch {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_META_JSON_INVALID' } };
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.schemaVersion !== 1) {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_META_SCHEMA_MISMATCH' } };
    }
    const ms = meta.scope || {};
    if (String(ms.levelId) !== levelId || String(ms.revisionId) !== revisionId || String(ms.runtimeId) !== runtimeId) {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_SCOPE_MISMATCH', scopeMatched: false } };
    }

    const scenario = SCENARIO_BY_ID.get(meta.scenarioId) || defaultScenario;
    state.scenarioId = scenario.scenarioId;
    if (PATTERN_CURRICULUM_STEPS.includes(meta.stepId)) state.stepId = meta.stepId;
    state.hintTiers = normalizeHintTiers(meta.hintTiers, knownHintTiers);
    if (scenario.options.some((o) => o.optionId === meta.selectedOptionId)) state.selectedOptionId = meta.selectedOptionId;
    if (scenario.forceTagOptions.some((f) => f.tag === meta.selectedForceTag)) state.selectedForceTag = meta.selectedForceTag;
    state.justificationDraft = typeof meta.justificationDraft === 'string' ? meta.justificationDraft.slice(0, MAX_JUSTIFICATION_CHARS) : '';

    const accepted = meta.justificationAccepted === true;
    const visible = accepted && meta.patternNameVisible === true;
    state.justificationAccepted = accepted;
    state.patternNameVisible = visible;
    state.patternName = visible ? scenario.patternName : null;
    state.revealedLabel = visible ? scenario.revealLabel : null;
    state.lastChoiceCorrect = accepted ? state.selectedOptionId === scenario.correctOptionId : null;
    state.runInFlight = false;

    return {
        state,
        restored: {
            ...summaryBase,
            metaRestored: true,
        },
    };
}

export const CURRICULUM_DRAFT_PERSISTENCE_CONTRACT = deepFreeze({
    rawDraftStorageKey: 'patternCodeDraftKey(scope) — exact gameCodeDraftKey format (codenavi:game:code:draft:v2:...:runtime:...), value is raw source string (same convention as writeGameDraft)',
    metaStorageKey: 'patternCurriculumMetaKey(scope) — patternCodeDraftKey(scope) + ":curriculum-exploration-meta"',
    persistedFields: [
        'draftText (raw code key)',
        'scope {levelId, revisionId, runtimeId}',
        'scenarioId',
        'stepId',
        'hintTiers (opened hint tiers from real hint panel)',
        'selectedOptionId',
        'selectedForceTag',
        'justificationDraft',
        'justificationAccepted',
        'patternNameVisible (only true when justificationAccepted === true)',
    ],
    notPersistedFields: [
        'runInFlight (transient in-flight flag — always reset to false on hydrate; reload never auto-reruns)',
        'last execution preview / last verdict record (re-fetched only when learner presses Run or Submit after reload)',
        'patternName and revealedLabel strings (never written to localStorage meta; derived from scenario bank on hydrate only when justificationAccepted && patternNameVisible)',
    ],
    clientLocalStorageTrustNoteVi: 'localStorage là kho phía trình duyệt do người dùng kiểm soát; model đảm bảo tính nhất quán nội tại (patternNameVisible chỉ bật khi justificationAccepted đã được chấm đạt) chứ không phải cơ chế bảo mật chống học viên sửa tay storage của chính mình.',
});
