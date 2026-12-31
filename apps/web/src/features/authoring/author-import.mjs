import { t } from '../../core/i18n/i18n.mjs';

/**
 * Pure authoring import validation and localized lifecycle/action labels.
 * Zero DOM or network dependencies.
 */

export const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

// L2: raw revision/lifecycle codes surfaced by the backend, localized in place.
const CODE_LABELS = {
    draft: () => t('Bản nháp', 'Draft'),
    validated: () => t('Đã kiểm định', 'Validated'),
    published: () => t('Đã xuất bản', 'Published'),
    archived: () => t('Đã lưu trữ', 'Archived'),
    validate: () => t('Kiểm định', 'Validate'),
    publish: () => t('Xuất bản', 'Publish'),
    archive: () => t('Lưu trữ', 'Archive'),
    queued: () => t('Đang chờ', 'Queued'),
    running: () => t('Đang chạy', 'Running'),
    finished: () => t('Đã hoàn tất', 'Finished'),
    canceled: () => t('Đã hủy', 'Canceled'),
};

export function authorCodeLabel(code) {
    const label = CODE_LABELS[code];
    return label ? label() : String(code || '');
}

export function isJsonFile(file) {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    const type = String(file.type || '').toLowerCase();
    if (name.endsWith('.json')) return true;
    return type === 'application/json' || type === 'text/json';
}

export function validateImportFile(file) {
    if (!file) return { ok: false, code: 'EMPTY_FILE' };
    if (!isJsonFile(file)) return { ok: false, code: 'NOT_JSON' };
    if (Number(file.size) > MAX_IMPORT_BYTES) return { ok: false, code: 'TOO_LARGE' };
    return { ok: true, code: null };
}

export function parseImportManifest(rawText) {
    try {
        const parsed = JSON.parse(String(rawText ?? ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, manifest: null, code: 'INVALID_JSON' };
        }
        return { ok: true, manifest: parsed, code: null };
    } catch {
        return { ok: false, manifest: null, code: 'INVALID_JSON' };
    }
}

const REVISION_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accept only a canonical UUID revision id; rejects traversal/control input. */
export function normalizeRevisionId(raw) {
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    return REVISION_UUID_PATTERN.test(value) ? value.toLowerCase() : null;
}

/** Build a validated, encoded authoring revision API path (null when ids are invalid). */
export function authoringRevisionPath(problemId, revisionId, action = null) {
    const pid = Number(problemId);
    const rid = normalizeRevisionId(revisionId);
    if (!Number.isSafeInteger(pid) || pid < 1 || !rid) return null;
    const basePath = `/authoring/problems/${encodeURIComponent(String(pid))}/revisions/${encodeURIComponent(rid)}`;
    return action === null || action === undefined ? basePath : `${basePath}/${encodeURIComponent(String(action))}`;
}
