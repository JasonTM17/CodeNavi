/**
 * Pure authoring revision policy shared by tests and browser/evidence tooling.
 *
 * No DOM globals, no imports, no I/O. This file models the Phase 41 authoring
 * contract separately from the HTTP server so negative cases (stale
 * expectedVersion, multiple publication pointers, audit private-test leaks and
 * lost conflict drafts) can be exercised deterministically.
 */

export const REVISION_STATUSES = Object.freeze([
    'draft',
    'validated',
    'in_review',
    'published',
    'archived',
]);

export const REVISION_TRANSITIONS = Object.freeze({
    draft: Object.freeze(['validated', 'archived']),
    validated: Object.freeze(['in_review', 'published', 'archived']),
    in_review: Object.freeze(['validated', 'published', 'archived']),
    published: Object.freeze(['published', 'archived']),
    archived: Object.freeze([]),
});

export const AUDIT_MINIMAL_FIELDS = Object.freeze(['action', 'createdAt', 'subject', 'uid']);

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sortDeep(value) {
    if (Array.isArray(value)) return value.map(sortDeep);
    if (isPlainObject(value)) {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortDeep(value[key]);
        return out;
    }
    return value;
}

function stableJson(value) {
    return JSON.stringify(sortDeep(value));
}

function isNonNegativeSafeInteger(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isRevisionStatus(value) {
    return typeof value === 'string' && REVISION_STATUSES.includes(value);
}

/**
 * Whether one lifecycle transition is legal. Publishing an already published
 * revision is allowed (the clean server uses re-publish as the pointer restore
 * path); archived revisions are terminal for the same revision id.
 */
export function canTransitionRevision(from, to) {
    if (!isRevisionStatus(from) || !isRevisionStatus(to)) return false;
    return REVISION_TRANSITIONS[from].includes(to);
}

export function transitionRevision(from, to) {
    const ok = canTransitionRevision(from, to);
    return { ok, from, to, reason: ok ? 'allowed_transition' : 'invalid_transition' };
}

/**
 * Optimistic cursor decision for expectedVersion. Matching non-negative safe
 * integers are accepted; any missing, malformed or differing value is a stale
 * conflict and must not mutate the revision.
 */
export function evaluateExpectedVersion({ currentVersion, expectedVersion } = {}) {
    const valid = isNonNegativeSafeInteger(currentVersion) && isNonNegativeSafeInteger(expectedVersion);
    if (!valid) {
        return {
            decision: 'conflict_stale',
            currentVersion: isNonNegativeSafeInteger(currentVersion) ? currentVersion : null,
            expectedVersion: isNonNegativeSafeInteger(expectedVersion) ? expectedVersion : null,
            reason: 'invalid_version',
        };
    }
    if (currentVersion === expectedVersion) {
        return { decision: 'accepted', currentVersion, expectedVersion, reason: 'version_match' };
    }
    return { decision: 'conflict_stale', currentVersion, expectedVersion, reason: 'version_mismatch' };
}

/**
 * Single active publication invariant: exactly one publication pointer, that
 * pointer resolves to a published revision, and the public catalog serves that
 * same revision. Superseded revisions may keep a historical `published` status
 * (the clean server does this), so the invariant is about the active pointer.
 */
export function checkSingleCurrentPublished({ revisions, publicationPointers, publicRevisionId } = {}) {
    const violations = [];
    const rows = Array.isArray(revisions) ? revisions : [];
    const pointers = Array.isArray(publicationPointers) ? publicationPointers : [];

    const seenIds = new Set();
    for (const row of rows) {
        if (!isPlainObject(row) || typeof row.id !== 'string' || !row.id.length) {
            violations.push('invalid_revision');
            continue;
        }
        if (seenIds.has(row.id)) violations.push('duplicate_revision_id');
        seenIds.add(row.id);
        if (!isRevisionStatus(row.status)) violations.push('invalid_revision_status');
    }

    if (!Array.isArray(publicationPointers) || pointers.some((p) => typeof p !== 'string' || !p.length)) {
        violations.push('invalid_pointer');
    }
    const cleanPointers = pointers.filter((p) => typeof p === 'string' && p.length);
    if (cleanPointers.length !== pointers.length) violations.push('invalid_pointer');
    if (cleanPointers.length === 0) violations.push('no_current_pointer');
    else if (cleanPointers.length > 1) violations.push('multiple_current_pointers');

    const current = cleanPointers.length === 1 ? cleanPointers[0] : null;
    const active = current ? rows.find((row) => isPlainObject(row) && row.id === current) : null;
    if (current && !active) violations.push('current_pointer_dangling');
    if (active && active.status !== 'published') violations.push('current_not_published');
    if (publicRevisionId !== current) violations.push('public_revision_mismatch');
    if (!rows.some((row) => isPlainObject(row) && row.status === 'published')) {
        violations.push('no_published_revision');
    }

    const unique = [...new Set(violations)].sort();
    return { ok: unique.length === 0, activeRevisionId: current, violations: unique };
}

export function auditLeakCount(value, sentinels = []) {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    let total = 0;
    for (const sentinel of sentinels) {
        if (typeof sentinel !== 'string' || sentinel.length === 0) continue;
        let cursor = text.indexOf(sentinel);
        while (cursor !== -1) {
            total += 1;
            cursor = text.indexOf(sentinel, cursor + sentinel.length);
        }
    }
    return total;
}

/** Project an audit event to the minimal decision fields only. */
export function redactAuditEvent(event) {
    const out = {};
    if (!isPlainObject(event)) return out;
    for (const key of AUDIT_MINIMAL_FIELDS) {
        if (Object.hasOwn(event, key)) out[key] = event[key];
    }
    return out;
}

/**
 * Verify that an audit entry uses only minimal fields and leaks no private
 * sentinel. `hasReason` and `hasRequestId` are reported so callers cannot
 * mistake a missing requirement for a proven one.
 */
export function verifyAuditEvent(event, { sentinels = [] } = {}) {
    const source = isPlainObject(event) ? event : {};
    const fields = Object.keys(source).sort();
    const minimalFieldsOnly = fields.every((field) => AUDIT_MINIMAL_FIELDS.includes(field));
    const missingFields = AUDIT_MINIMAL_FIELDS.filter((field) => !Object.hasOwn(source, field));
    const hasActor = typeof source.uid === 'number' && Number.isSafeInteger(source.uid) && source.uid >= 0;
    const hasReason = Object.hasOwn(source, 'reason');
    const hasRequestId = Object.hasOwn(source, 'requestId') || Object.hasOwn(source, 'request_id');
    const privateLeakCount = auditLeakCount(source, sentinels);
    return {
        fields,
        minimalFieldsOnly,
        missingFields,
        hasActor,
        hasReason,
        hasRequestId,
        privateLeakCount,
        ok: minimalFieldsOnly && missingFields.length === 0 && hasActor && privateLeakCount === 0,
    };
}

/**
 * After one publisher wins, the conflicted author's own revision must still be
 * retrievable intact: same id, same status, same digest and same manifest, and
 * it must not be the revision the publication pointer now serves.
 */
export function evaluateConflictDraftRetention({ before, after, currentRevisionId } = {}) {
    const beforeEncoder = isPlainObject(before) ? before : null;
    const afterEncoder = isPlainObject(after) ? after : null;
    const checks = {
        afterPresent: afterEncoder !== null,
        sameRevisionId: beforeEncoder !== null && afterEncoder !== null && beforeEncoder.revisionId === afterEncoder.revisionId,
        statusUnchanged: beforeEncoder !== null && afterEncoder !== null && beforeEncoder.status === afterEncoder.status,
        statusPreserved:
            beforeEncoder !== null &&
            afterEncoder !== null &&
            (afterEncoder.status === 'draft' || afterEncoder.status === 'validated'),
        digestUnchanged:
            beforeEncoder !== null &&
            afterEncoder !== null &&
            typeof beforeEncoder.digest === 'string' &&
            beforeEncoder.digest.length > 0 &&
            beforeEncoder.digest === afterEncoder.digest,
        manifestEqual:
            beforeEncoder !== null &&
            afterEncoder !== null &&
            beforeEncoder.manifest !== undefined &&
            afterEncoder.manifest !== undefined &&
            stableJson(beforeEncoder.manifest) === stableJson(afterEncoder.manifest),
        notCurrentRevision:
            beforeEncoder !== null &&
            afterEncoder !== null &&
            typeof currentRevisionId === 'string' &&
            currentRevisionId.length > 0 &&
            afterEncoder.revisionId !== currentRevisionId,
    };
    return { retained: Object.values(checks).every(Boolean), checks };
}
