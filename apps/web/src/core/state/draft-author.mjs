/**
 * Authoring draft persistence helpers (split from ./draft-store.mjs, re-exported there).
 *
 * Layer contract (folder-layout.test.mjs): core/state/ stays free of DOM/UI/HTTP/features.
 */
import { readDraftRaw, writeDraftRaw, removeDraftRaw } from './draft-storage.mjs';

export const AUTHOR_DRAFT_VERSION = 1;
export const AUTHOR_DRAFT_PREFIX = 'codenavi:author:draft:1';
export const MAX_DRAFT_RAW_BYTES = 1024 * 1024;

const AUTHOR_TEXT_FIELDS = ['title', 'statementVi', 'statementEn', 'raw', 'existingProblem'];

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasValue(value) {
    return value !== null && value !== undefined && String(value).trim() !== '';
}

function utf8Bytes(value) {
    try {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
    } catch {}
    return String(value).length * 3;
}

function normalizeProblemId(value) {
    const id = Number(value);
    return /^[1-9]\d*$/.test(String(value ?? '').trim()) && Number.isSafeInteger(id) ? id : null;
}

export function authorDraftTarget(targetInfo) {
    const info = isObject(targetInfo) ? targetInfo : {};
    const problemId = normalizeProblemId(info.problemId);
    if (problemId === null) return 'new';
    if (hasValue(info.revisionId)) {
        return `${problemId}:${encodeURIComponent(String(info.revisionId))}`;
    }
    return String(problemId);
}

export function authorDraftKey(targetInfo) {
    if (!isObject(targetInfo)) return null;
    const { domainId, userId } = targetInfo;
    if (!hasValue(domainId) || !hasValue(userId)) return null;
    return `${AUTHOR_DRAFT_PREFIX}:${encodeURIComponent(String(domainId))}:${encodeURIComponent(String(userId))}:${authorDraftTarget(targetInfo)}`;
}

function isValidAuthorDraft(value) {
    if (!isObject(value)) return false;
    if (value.v !== AUTHOR_DRAFT_VERSION) return false;
    if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt) || value.savedAt < 0) return false;
    if (typeof value.target !== 'string' || value.target.length === 0) return false;
    for (const field of AUTHOR_TEXT_FIELDS) {
        if (typeof value[field] !== 'string') return false;
    }
    if (utf8Bytes(value.raw) > MAX_DRAFT_RAW_BYTES) return false;
    return true;
}

export function serializeAuthorDraft(targetInfo, data = {}, now = Date.now()) {
    if (!isObject(data)) return null;
    const draft = {
        v: AUTHOR_DRAFT_VERSION,
        savedAt: typeof now === 'number' && Number.isFinite(now) && now >= 0 ? now : Date.now(),
        target: authorDraftTarget(targetInfo),
    };
    for (const field of AUTHOR_TEXT_FIELDS) {
        const value = data[field];
        if (value === undefined || value === null) draft[field] = '';
        else if (typeof value === 'string') draft[field] = value;
        else return null;
    }
    if (!isValidAuthorDraft(draft)) return null;
    try {
        return JSON.stringify(draft);
    } catch {
        return null;
    }
}

export function parseAuthorDraft(text, expectedTarget) {
    if (typeof text !== 'string' || !text) return null;
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isValidAuthorDraft(value)) return null;
    const expected =
        typeof expectedTarget === 'string'
            ? expectedTarget
            : isObject(expectedTarget)
              ? authorDraftTarget(expectedTarget)
              : null;
    if (expected !== null && value.target !== expected) return null;
    return {
        v: AUTHOR_DRAFT_VERSION,
        savedAt: value.savedAt,
        target: value.target,
        title: value.title,
        statementVi: value.statementVi,
        statementEn: value.statementEn,
        raw: value.raw,
        existingProblem: value.existingProblem,
    };
}

export function readAuthorDraft(targetInfo, storageOverride) {
    const key = authorDraftKey(targetInfo);
    if (!key) return null;
    const text = readDraftRaw(key, storageOverride);
    return parseAuthorDraft(text, authorDraftTarget(targetInfo));
}

export function writeAuthorDraft(targetInfo, data, now = Date.now(), storageOverride) {
    if (now && typeof now === 'object') {
        storageOverride = now;
        now = Date.now();
    }
    const key = authorDraftKey(targetInfo);
    if (!key) return false;
    const serialized = serializeAuthorDraft(targetInfo, data, now);
    if (serialized === null) return false;
    return writeDraftRaw(key, serialized, storageOverride);
}

export function clearAuthorDraft(targetInfo, storageOverride) {
    const key = authorDraftKey(targetInfo);
    if (!key) return false;
    return removeDraftRaw(key, storageOverride);
}
