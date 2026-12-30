/**
 * Draft wire v1 cross-stack gate: parsers + pure issue finder.
 *
 * Shared by `tests/contracts/draft-wire-v1.test.mjs` (the contract test) and by
 * mutation evidence runs (a temp script feeding mutated copies of the same
 * sources). Keeping one implementation is what makes the mutation proof
 * non-vacuous: the mutation lane exercises the exact gate the test uses.
 *
 * Parsing rulings (narrow, documented, never a skip):
 *  - Web is *executed* with an injected `apiFn`; bodies are the real ones.
 *  - Kotlin is parsed with two anchors: `data class Name(` blocks for property
 *    names, and `fun <name>(` slices closed by a dedented `    }` line.
 *  - A side that stops matching yields `UNPARSABLE_*` issues -> FAIL.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DRAFT_WIRE_FILES = Object.freeze({
    fixture: 'packages/contracts/fixtures/draft-wire-v1.json',
    springDtos: 'apps/server/modules/learning/src/main/kotlin/vn/codenavi/learning/dto/LearningDtos.kt',
    springController: 'apps/server/modules/learning/src/main/kotlin/vn/codenavi/learning/controller/LearningController.kt',
    webClient: 'apps/web/src/core/http/draft-sync-client.mjs',
    webDraftStore: 'apps/web/src/core/state/draft-store.mjs',
    androidCodec: 'apps/android/app/src/main/java/dev/codenavi/app/core/network/TutorAndLearningWireCodec.kt',
    androidClient: 'apps/android/app/src/main/java/dev/codenavi/app/core/network/OkHttpLearningAndTutorClient.kt',
});

export const BODY_SETS = Object.freeze(['putDraftBody', 'deleteDraftBody', 'preferencesBody']);
export const RESPONSE_SETS = Object.freeze(['draftHttpResponse', 'draftSavedResponse', 'draftDeletedResponse', 'conflictBody']);
export const ALL_SETS = Object.freeze([...BODY_SETS, ...RESPONSE_SETS, 'pathQueryParams']);

const SPRING_REQUEST_DTO = {
    putDraftBody: 'SyncDraftRequest',
    deleteDraftBody: 'DeleteDraftRequest',
    preferencesBody: 'SavePreferencesRequest',
};
const SPRING_RESPONSE_DTO = {
    draftHttpResponse: 'DraftHttpResponse',
    draftSavedResponse: 'DraftSavedResponse',
    draftDeletedResponse: 'DraftDeletedResponse',
    conflictBody: 'DraftConflictResponse',
};
/** Every request-body field must also be *read* by the controller, not only declared. */
const SPRING_CONTROLLER_ANCHOR = {
    putDraftBody: { content: 'readsContent', baseVersion: 'readsBaseVersion' },
    deleteDraftBody: { baseVersion: 'readsBaseVersion' },
    preferencesBody: { settings: 'readsSettings', baseVersion: 'readsBaseVersion' },
};
const ANDROID_RESPONSE_DECODE = {
    draftHttpResponse: 'decodeDraftResponse',
    draftSavedResponse: 'decodeDraftSaved',
    draftDeletedResponse: 'decodeDraftDeleted',
};
export { ANDROID_RESPONSE_DECODE, SPRING_REQUEST_DTO, SPRING_RESPONSE_DTO };

const lf = (text) => String(text).replace(/\r\n/g, '\n');
const sorted = (list) => [...list].sort();
const sameSet = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && sorted(a).every((value, index) => value === sorted(b)[index]);

// ---------------------------------------------------------------------------
// Narrow Kotlin anchors
// ---------------------------------------------------------------------------

/** `data class Name(\n ... \n)` blocks -> property names. */
export function parseKotlinDtoClasses(text) {
    const src = lf(text);
    const classes = new Map();
    for (const block of src.matchAll(/data class ([A-Za-z_][A-Za-z0-9]*)\(\n([\s\S]*?)\n\)\n/gu)) {
        const fields = [...block[2].matchAll(/^\s+val ([A-Za-z_][A-Za-z0-9_]*):/gmu)].map((match) => match[1]);
        classes.set(block[1], fields);
    }
    return classes;
}

/**
 * One top-level Kotlin function body: `fun <name>(` up to the first dedented
 * `    }`. Returns null when the anchor is gone (unparsable, never skipped).
 */
export function parseKotlinFunctionSlice(text, fnName) {
    const src = lf(text);
    const start = src.indexOf(`fun ${fnName}(`);
    if (start < 0) return null;
    const end = src.indexOf('\n    }\n', start);
    if (end < 0) return null;
    return src.slice(start, end);
}

/** `put("field", ...)` names a body builder emits. */
export function parseAndroidBodyFields(text, fnName) {
    const slice = parseKotlinFunctionSlice(text, fnName);
    if (slice === null) return null;
    const fields = [...slice.matchAll(/put\("([A-Za-z_][A-Za-z0-9_]*)"/gu)].map((match) => match[1]);
    return fields.length > 0 ? fields : null;
}

/** `checkRequiredInOrder(obj, listOf("a", ...))` names a decoder requires. */
export function parseAndroidRequiredKeys(text, fnName) {
    const slice = parseKotlinFunctionSlice(text, fnName);
    if (slice === null) return null;
    const call = slice.match(/checkRequiredInOrder\(\s*obj,\s*listOf\(([^)]*)\)/u);
    if (!call) return null;
    const keys = [...call[1].matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/gu)].map((match) => match[1]);
    return keys.length > 0 ? keys : null;
}

/** Field names a decoder touches anywhere (required list + optional reads). */
export function parseAndroidTouchedKeys(text, fnName) {
    const slice = parseKotlinFunctionSlice(text, fnName);
    if (slice === null) return null;
    const touched = [...slice.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/gu)].map((match) => match[1]);
    return touched.length > 0 ? touched : null;
}

/** `add("language" to language)` query params a URL builder emits. */
export function parseAndroidQueryKeys(text, fnName) {
    const slice = parseKotlinFunctionSlice(text, fnName);
    if (slice === null) return null;
    const keys = [...slice.matchAll(/add\("([A-Za-z_][A-Za-z0-9_]*)" to/gu)].map((match) => match[1]);
    return keys.length > 0 ? keys : null;
}

// ---------------------------------------------------------------------------
// Spring observations
// ---------------------------------------------------------------------------

export function parseControllerAnchors(text) {
    const src = lf(text);
    return {
        readsBaseVersion: src.includes('node.has("baseVersion")'),
        readsContent: src.includes('node.get("content")'),
        readsCode: src.includes('node.get("code")'),
        readsSettings: src.includes('node.has("settings")'),
        readsSettingsJson: src.includes('node.has("settingsJson")'),
        emptyDraftExistsFalse: /exists = false,\s*track =/u.test(src),
        queryParams: [...src.matchAll(/@RequestParam\(required = false\) ([A-Za-z_][A-Za-z0-9_]*)/gu)].map((match) => match[1]),
    };
}

export function collectSpringObservations(dtoText, controllerText) {
    return { dto: parseKotlinDtoClasses(dtoText), controller: parseControllerAnchors(controllerText) };
}

// ---------------------------------------------------------------------------
// Android observations
// ---------------------------------------------------------------------------

export function collectAndroidObservations(codecText, clientText) {
    return {
        bodies: {
            putDraftBody: parseAndroidBodyFields(codecText, 'draftMutationBody'),
            preferencesBody: parseAndroidBodyFields(codecText, 'preferencesBody'),
        },
        required: Object.fromEntries(
            Object.entries(ANDROID_RESPONSE_DECODE).map(([setName, fnName]) => [setName, parseAndroidRequiredKeys(codecText, fnName)]),
        ),
        touched: { conflictBody: parseAndroidTouchedKeys(codecText, 'decodeDraftConflict409') },
        deleteQueryKeys: parseAndroidQueryKeys(clientText, 'draftUrl'),
    };
}

// ---------------------------------------------------------------------------
// Web observations (the real client, executed)
// ---------------------------------------------------------------------------

const SESSION = { domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: 'csrf-a' };
const DRAFT = { track: 'sql', problemId: 21, language: 'postgresql', revisionId: 'rev-1' };
const SAVED = {
    ok: true,
    track: 'sql',
    problemId: 21,
    language: 'postgresql',
    revisionId: 'rev-1',
    version: 4,
    content: 'SELECT 1;',
    code: 'SELECT 1;',
    updatedAt: '2026-12-30T00:00:01Z',
};
const ABSENT = {
    exists: false,
    track: 'sql',
    problemId: 21,
    language: 'postgresql',
    revisionId: 'rev-1',
    version: 0,
    content: '',
    code: '',
    deleted: false,
    updatedAt: null,
};
const PREFERENCES = { ok: true, version: 2, settings: { theme: 'dark' }, updatedAt: '2026-12-30T00:00:03Z' };

function stubLocation() {
    if (!globalThis.location) {
        globalThis.location = { pathname: '/codenavi/', href: 'http://127.0.0.1:8080/codenavi/', origin: 'http://127.0.0.1:8080', search: '' };
    }
}

/** Execute a client module (real or mutated copy) and observe what it puts on the wire. */
export async function collectWebObservations(moduleHref) {
    stubLocation();
    const { createDraftSyncClient } = await import(moduleHref);
    const calls = [];
    const apiFn = async (path, body, options) => {
        calls.push({ path, body, method: options?.method });
        if (path === '/learning/preferences') return PREFERENCES;
        if (options?.method === 'GET') return ABSENT; // Spring answers 200 { exists: false }
        return SAVED;
    };
    const client = createDraftSyncClient({ apiFn, getSession: () => SESSION, now: () => 0, pullOnFirstWrite: false });

    await client.pushDraft({ ...DRAFT, content: 'SELECT 1;', baseVersion: 3 });
    await client.deleteDraft({ ...DRAFT, baseVersion: 3 });
    await client.readPreferences();
    await client.writePreferences({ theme: 'light' });
    const pull = await client.pullDraft(DRAFT);

    const draftCalls = calls.filter((call) => call.path.startsWith('/learning/drafts/'));
    const put = draftCalls.find((call) => call.method === 'PUT');
    const del = draftCalls.find((call) => call.method === 'DELETE');
    const preferencesPut = calls.find((call) => call.path === '/learning/preferences' && call.method === 'PUT');
    const bodyKeys = (call) => (call && call.body && typeof call.body === 'object' ? Object.keys(call.body) : null);
    const queryKeys = put ? [...new URLSearchParams(put.path.split('?')[1] ?? '').keys()] : null;

    return {
        bodies: {
            putDraftBody: bodyKeys(put),
            deleteDraftBody: bodyKeys(del),
            preferencesBody: bodyKeys(preferencesPut),
        },
        queryKeys,
        existsFalseMissing: pull.ok === false && pull.missing === true && pull.awaitingRemote === false,
        existsFalseResult: pull,
    };
}

/**
 * Execute a *mutated* copy of the Web client by writing it into `tmpDir` and
 * rewriting its one relative import to the real `draft-store` module URL.
 */
export async function collectWebObservationsFromSource(sourceText, { tmpDir, draftStoreHref, importSpecifier = "'../state/draft-store.mjs'" }) {
    mkdirSync(tmpDir, { recursive: true });
    const target = join(tmpDir, 'draft-sync-client.mjs');
    const rewritten = lf(sourceText).replace(importSpecifier, `'${draftStoreHref}'`);
    writeFileSync(target, rewritten, 'utf8');
    return collectWebObservations(pathToFileURL(target).href);
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

export function findDraftWireIssues({ fixture, spring, android, web }) {
    const issues = [];
    const fail = (code, detail) => issues.push(`${code}: ${detail}`);

    if (!fixture || typeof fixture !== 'object') {
        return ['FIXTURE_UNPARSABLE: packages/contracts/fixtures/draft-wire-v1.json must be a JSON object'];
    }
    if (fixture.contract !== 'draft-wire-v1' || fixture.schemaVersion !== 1) {
        fail('FIXTURE_HEADER', 'contract/schemaVersion must be draft-wire-v1/1');
    }
    for (const name of ALL_SETS) {
        const set = fixture[name];
        if (!Array.isArray(set) || set.length === 0 || new Set(set).size !== set.length) fail('FIXTURE_SET_INVALID', name);
    }
    if (fixture.emptyDraft?.exists !== false) fail('FIXTURE_EMPTY_DRAFT', 'emptyDraft must be { exists: false }');

    // --- Spring: DTO property names superset the fixture; aliases must be read too.
    if (!spring?.dto || spring.dto.size === 0) {
        fail('UNPARSABLE_SPRING_DTOS', 'no `data class Name(` block matched in LearningDtos.kt');
    } else {
        for (const [setName, dtoName] of Object.entries(SPRING_REQUEST_DTO)) {
            const fields = spring.dto.get(dtoName);
            if (!fields) {
                fail('SPRING_DTO_MISSING', `${dtoName} not declared`);
                continue;
            }
            if (fields.includes('version')) fail('SPRING_LOCK_FIELD_RENAMED', `${dtoName}.version must stay baseVersion`);
            const aliases = fixture.serverDtoAliases?.[setName] ?? {};
            for (const field of fixture[setName] ?? []) {
                const controllerAnchor = SPRING_CONTROLLER_ANCHOR[setName]?.[field];
                if (controllerAnchor && !spring.controller?.[controllerAnchor]) {
                    fail('SPRING_CONTROLLER_ANCHOR_LOST', `${setName}.${field} relies on ${controllerAnchor} in LearningController.kt`);
                }
                if (fields.includes(field)) continue;
                const alias = aliases[field];
                if (alias && fields.includes(alias)) {
                    // A declared DTO alias is only acceptable while the controller
                    // still reads the wire name itself (proved by the anchor above).
                    if (!spring.controller?.[controllerAnchor]) {
                        fail('SPRING_ALIAS_UNPROVEN', `${dtoName}.${alias} may not stand in for ${field} without the controller branch`);
                    }
                    continue;
                }
                fail('SPRING_FIELD_MISSING', `${dtoName} lacks ${field}`);
            }
        }
        for (const [setName, dtoName] of Object.entries(SPRING_RESPONSE_DTO)) {
            const fields = spring.dto.get(dtoName);
            if (!fields) {
                fail('SPRING_DTO_MISSING', `${dtoName} not declared`);
                continue;
            }
            for (const field of fixture[setName] ?? []) {
                if (!fields.includes(field)) fail('SPRING_FIELD_MISSING', `${dtoName} lacks ${field}`);
            }
        }
        const httpFields = spring.dto.get('DraftHttpResponse') ?? [];
        if (!httpFields.includes('exists')) fail('SPRING_EMPTY_DRAFT_UNREPRESENTABLE', 'DraftHttpResponse must carry exists');
        if (!spring.controller?.emptyDraftExistsFalse) fail('SPRING_EMPTY_DRAFT_BRANCH_LOST', 'getDraft must still answer exists = false');
        for (const field of fixture.pathQueryParams ?? []) {
            if (!(spring.controller?.queryParams ?? []).includes(field)) fail('SPRING_QUERY_PARAM_MISSING', `no @RequestParam(required = false) ${field}`);
        }
    }

    // --- Android: body builders, decoders and the DELETE lock query.
    const observedPutBody = android?.bodies?.putDraftBody;
    if (!observedPutBody) {
        fail('UNPARSABLE_ANDROID_BODY', '`fun draftMutationBody(` / put(...) anchor not matched in TutorAndLearningWireCodec.kt');
    } else {
        const observed = new Set(observedPutBody);
        // Required wire fields must all be emitted; the only other sanctioned names
        // are the path params the codec echoes so the server can resolve them either way.
        const sanctioned = new Set([...(fixture.putDraftBody ?? []), ...(fixture.pathQueryParams ?? [])]);
        for (const field of fixture.putDraftBody ?? []) {
            if (!observed.has(field)) fail('ANDROID_FIELD_MISSING', `draftMutationBody lacks ${field}`);
        }
        for (const field of observed) {
            if (!sanctioned.has(field)) fail('ANDROID_FIELD_EXTRA', `draftMutationBody emits unknown ${field}`);
        }
        if (observed.has('version')) fail('ANDROID_LOCK_FIELD_RENAMED', 'draftMutationBody must send baseVersion, not version');
    }
    const prefBody = android?.bodies?.preferencesBody;
    if (!prefBody) {
        fail('UNPARSABLE_ANDROID_BODY', '`fun preferencesBody(` anchor not matched');
    } else if (!sameSet(sorted(prefBody), sorted(fixture.preferencesBody ?? []))) {
        fail('ANDROID_PREFERENCES_BODY_MISMATCH', `preferencesBody emits ${sorted(prefBody).join(',')}`);
    }
    for (const [setName, fnName] of Object.entries(ANDROID_RESPONSE_DECODE)) {
        const observed = android?.required?.[setName];
        if (!observed) {
            fail('UNPARSABLE_ANDROID_DECODER', `${fnName}: checkRequiredInOrder(obj, listOf(...)) not matched`);
            continue;
        }
        if (!sameSet(sorted(observed), sorted(fixture[setName] ?? []))) {
            fail('ANDROID_RESPONSE_MISMATCH', `${fnName} requires ${sorted(observed).join(',')}`);
        }
    }
    const conflictTouched = android?.touched?.conflictBody;
    if (!conflictTouched) {
        fail('UNPARSABLE_ANDROID_DECODER', 'decodeDraftConflict409 anchor not matched');
    } else {
        for (const field of fixture.conflictBody ?? []) {
            if (!conflictTouched.includes(field)) fail('ANDROID_FIELD_MISSING', `decodeDraftConflict409 never reads ${field}`);
        }
    }
    const deleteQueryKeys = android?.deleteQueryKeys;
    if (!deleteQueryKeys) {
        fail('UNPARSABLE_ANDROID_URL', '`fun draftUrl(` add("name" to ...) anchor not matched in OkHttpLearningAndTutorClient.kt');
    } else {
        for (const field of fixture.deleteDraftBody ?? []) {
            if (!deleteQueryKeys.includes(field)) fail('ANDROID_FIELD_MISSING', `DELETE lock key ${field} is not sent`);
        }
        if (deleteQueryKeys.includes('version')) fail('ANDROID_LOCK_FIELD_RENAMED', 'draftUrl must carry baseVersion, not version');
    }

    // --- Web: exact body sets, exact query keys, exists:false understood.
    for (const setName of BODY_SETS) {
        const observed = web?.bodies?.[setName];
        if (!Array.isArray(observed) || observed.length === 0) {
            fail('UNPARSABLE_WEB_BODY', `${setName}: the executed client sent no such body`);
            continue;
        }
        for (const field of fixture[setName] ?? []) {
            if (!observed.includes(field)) fail('WEB_FIELD_MISSING', `${setName} does not send ${field}`);
        }
        for (const field of observed) {
            if (!(fixture[setName] ?? []).includes(field)) fail('WEB_FIELD_EXTRA', `${setName} sends unknown ${field}`);
        }
    }
    if (!Array.isArray(web?.queryKeys) || web.queryKeys.length === 0) {
        fail('UNPARSABLE_WEB_PATH', 'the executed PUT carried no query string');
    } else if (!sameSet(sorted(web.queryKeys), sorted(fixture.pathQueryParams ?? []))) {
        fail('WEB_PATH_QUERY_MISMATCH', `PUT query carries ${sorted(web.queryKeys).join(',')}`);
    }
    if (web?.existsFalseMissing !== true) {
        fail('WEB_EXISTS_FALSE_UNREAD', 'pullDraft() must map 200 { exists: false } to { missing: true }');
    }

    return [...new Set(issues)].sort();
}
