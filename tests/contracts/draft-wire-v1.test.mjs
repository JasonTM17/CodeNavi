/**
 * Cross-stack contract lock: learning draft wire v1 (Spring ⇄ Web ⇄ Android).
 *
 * WHY THIS EXISTS (drift already shipped once): the Web client used to send
 * `{ code, version }` while `LearningController.readBaseVersion` reads
 * `baseVersion` and silently falls back to `0`, and Android sent `baseVersion`.
 * The Web `409` conflict path could therefore never fire in production, and no
 * test could see it: the browser suite runs the sealed Node oracle, never the
 * three real implementations. Commit `d57a9191f` fixed the Web body; nothing
 * compared the three sides, so this gate now pins the field names themselves.
 *
 * Sources read-only (never edited here):
 *  - Spring DTO property names  `apps/server/modules/learning/.../dto/LearningDtos.kt`
 *  - Spring wire parse anchors  `.../controller/LearningController.kt`
 *  - Web real client bodies     `apps/web/src/core/http/draft-sync-client.mjs` (executed)
 *  - Android codec builders     `apps/android/.../TutorAndLearningWireCodec.kt`
 *  - Android DELETE transport   `apps/android/.../OkHttpLearningAndTutorClient.kt`
 *  - Canonical field sets       `packages/contracts/fixtures/draft-wire-v1.json`
 *
 * Parsers and the pure issue finder live in `draft-wire-v1-gate.mjs` so the
 * mutation evidence runs exercise the exact same gate.
 *
 * Run: `node --test tests/contracts/draft-wire-v1.test.mjs`
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
    ALL_SETS,
    ANDROID_RESPONSE_DECODE,
    BODY_SETS,
    DRAFT_WIRE_FILES,
    SPRING_REQUEST_DTO,
    SPRING_RESPONSE_DTO,
    collectAndroidObservations,
    collectSpringObservations,
    collectWebObservations,
    collectWebObservationsFromSource,
    findDraftWireIssues,
} from './draft-wire-v1-gate.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');
const path = (rel) => join(ROOT, rel);
const read = (rel) => readFileSync(path(rel), 'utf8');

const FIXTURE_TEXT = read(DRAFT_WIRE_FILES.fixture);
const FIXTURE = JSON.parse(FIXTURE_TEXT);
const SPRING_DTO_TEXT = read(DRAFT_WIRE_FILES.springDtos);
const SPRING_CONTROLLER_TEXT = read(DRAFT_WIRE_FILES.springController);
const ANDROID_CODEC_TEXT = read(DRAFT_WIRE_FILES.androidCodec);
const ANDROID_CLIENT_TEXT = read(DRAFT_WIRE_FILES.androidClient);
const WEB_TEXT = read(DRAFT_WIRE_FILES.webClient);
const DRAFT_STORE_HREF = pathToFileURL(path(DRAFT_WIRE_FILES.webDraftStore)).href;

const SPRING = collectSpringObservations(SPRING_DTO_TEXT, SPRING_CONTROLLER_TEXT);
const ANDROID = collectAndroidObservations(ANDROID_CODEC_TEXT, ANDROID_CLIENT_TEXT);

const sorted = (list) => [...list].sort();
const gate = (observations) => findDraftWireIssues({ fixture: FIXTURE, spring: SPRING, android: ANDROID, ...observations });

// ---------------------------------------------------------------------------
// 1. Parsers actually parse (an unparsable side is a failure, never a skip)
// ---------------------------------------------------------------------------

test('the three sources parse deterministically into non-empty field sets', () => {
    for (const dtoName of [...Object.values(SPRING_REQUEST_DTO), ...Object.values(SPRING_RESPONSE_DTO)]) {
        assert.ok(SPRING.dto.has(dtoName), `LearningDtos.kt must declare ${dtoName}`);
        assert.ok(SPRING.dto.get(dtoName).length > 0, `${dtoName} must declare at least one val`);
    }
    assert.ok(SPRING.controller.readsBaseVersion, 'LearningController.readBaseVersion must read baseVersion');
    assert.ok(SPRING.controller.readsContent, 'putDraft must read content');
    assert.ok(SPRING.controller.readsSettings && SPRING.controller.readsSettingsJson, 'putPreferences must accept settings and settingsJson');

    for (const [setName, fnName] of Object.entries(ANDROID_RESPONSE_DECODE)) {
        assert.ok(ANDROID.required[setName], `${fnName} must expose checkRequiredInOrder(obj, listOf(...))`);
    }
    assert.ok(ANDROID.bodies.putDraftBody, 'draftMutationBody must emit put(...) fields');
    assert.ok(ANDROID.bodies.preferencesBody, 'preferencesBody must emit put(...) fields');
    assert.ok(ANDROID.deleteQueryKeys, 'draftUrl must emit add("name" to ...) query params');

    // The fixture records DTO naming exactly: camelCase, no invented snake_case.
    for (const name of ALL_SETS) {
        for (const field of FIXTURE[name]) {
            assert.match(field, /^[a-z][A-Za-z0-9]*$/u, `${name}.${field} must be camelCase`);
        }
    }
});

// ---------------------------------------------------------------------------
// 2. Baseline gate on the current tree (post-fix `d57a9191f`)
// ---------------------------------------------------------------------------

test('baseline: Spring, Web and Android agree with the draft-wire-v1 fixture', async (t) => {
    const web = await collectWebObservations(pathToFileURL(path(DRAFT_WIRE_FILES.webClient)).href);
    const issues = gate({ web });
    assert.deepEqual(issues, [], `zero cross-stack field drift:\n${issues.join('\n')}`);

    const counts = {
        springRequestFields: Object.values(SPRING_REQUEST_DTO).reduce((sum, name) => sum + SPRING.dto.get(name).length, 0),
        springResponseFields: Object.values(SPRING_RESPONSE_DTO).reduce((sum, name) => sum + SPRING.dto.get(name).length, 0),
        androidBodyFields: ANDROID.bodies.putDraftBody.length + ANDROID.bodies.preferencesBody.length,
        androidResponseFields: Object.values(ANDROID.required).reduce((sum, keys) => sum + keys.length, 0),
        androidQueryFields: ANDROID.deleteQueryKeys.length,
        webBodyFields: BODY_SETS.reduce((sum, name) => sum + web.bodies[name].length, 0),
        webPathQueryFields: web.queryKeys.length,
        fixtureSetFields: ALL_SETS.reduce((sum, name) => sum + FIXTURE[name].length, 0),
    };
    t.diagnostic(`counts ${JSON.stringify(counts)}`);
    assert.equal(counts.fixtureSetFields, 35, 'fixture: 2+1+2 request, 10+9+7 response, 2 conflict, 2 query');
    assert.equal(counts.webBodyFields, 5, 'web request bodies carry exactly the fixture names');
    assert.equal(counts.androidResponseFields, 26, 'android decoders require exactly 10+9+7 response names');
    assert.equal(web.existsFalseMissing, true, 'the Web client resolves 200 { exists: false } as missing');
});

// ---------------------------------------------------------------------------
// 3. Mutation proof (temp copies only; the real sources are never touched)
// ---------------------------------------------------------------------------

function mutateClassFields(dtoText, className, replacements) {
    const src = dtoText.replace(/\r\n/g, '\n');
    const start = src.indexOf(`data class ${className}(`);
    assert.ok(start >= 0, `${className} present in the source copy`);
    const end = src.indexOf('\n)\n', start);
    assert.ok(end > start, `${className} block closed`);
    let block = src.slice(start, end);
    for (const [from, to] of replacements) {
        assert.ok(block.includes(from), `mutation anchor present: ${from}`);
        block = block.replace(from, to);
    }
    return src.slice(0, start) + block + src.slice(end);
}

function mutateFunctionBody(codecText, fnName, replacements) {
    const src = codecText.replace(/\r\n/g, '\n');
    const start = src.indexOf(`fun ${fnName}(`);
    assert.ok(start >= 0, `${fnName} present in the source copy`);
    const end = src.indexOf('\n    }\n', start);
    assert.ok(end > start, `${fnName} closed`);
    let body = src.slice(start, end);
    for (const [from, to] of replacements) {
        assert.ok(body.includes(from), `mutation anchor present: ${from}`);
        body = body.replace(from, to);
    }
    return src.slice(0, start) + body + src.slice(end);
}

function tempDir(t) {
    const dir = mkdtempSync(join(os.tmpdir(), 'codenavi-draft-wire-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('mutation 1 — Spring renames the lock field baseVersion -> version: gate fails', () => {
    const mutated = mutateClassFields(SPRING_DTO_TEXT, 'SyncDraftRequest', [['val baseVersion: Long', 'val version: Long']]);
    const spring = collectSpringObservations(mutated, SPRING_CONTROLLER_TEXT);
    const issues = findDraftWireIssues({ fixture: FIXTURE, spring, android: ANDROID, web: null }).filter((issue) => issue.startsWith('SPRING_'));
    assert.deepEqual(issues, [
        'SPRING_FIELD_MISSING: SyncDraftRequest lacks baseVersion',
        'SPRING_LOCK_FIELD_RENAMED: SyncDraftRequest.version must stay baseVersion',
    ], 'renaming the lock field must fail');
});

test('mutation 2 — Web stops understanding 200 { exists: false }: gate fails', async (t) => {
    const mutated = WEB_TEXT.replace("if (data?.exists === false) {", "if (data?.exists !== false) {");
    assert.ok(mutated.includes('data?.exists !== false'), 'the exists branch was actually flipped');
    const web = await collectWebObservationsFromSource(mutated, { tmpDir: tempDir(t), draftStoreHref: DRAFT_STORE_HREF });
    assert.equal(web.existsFalseMissing, false, 'the mutated client treats a missing draft as present');
    assert.deepEqual(gate({ web }), ['WEB_EXISTS_FALSE_UNREAD: pullDraft() must map 200 { exists: false } to { missing: true }']);
});

test('mutation 3 — Android drops content from the PUT body builder: gate fails', () => {
    const mutated = mutateFunctionBody(ANDROID_CODEC_TEXT, 'draftMutationBody', [['        put("content", content)\n', '']]);
    const android = collectAndroidObservations(mutated, ANDROID_CLIENT_TEXT);
    assert.deepEqual(sorted(android.bodies.putDraftBody), ['baseVersion', 'language', 'revisionId']);
    const issues = findDraftWireIssues({ fixture: FIXTURE, spring: SPRING, android, web: null });
    assert.ok(issues.includes('ANDROID_FIELD_MISSING: draftMutationBody lacks content'), issues.join('\n'));
});

test('mutation 4 (regression of d57a9191f) — Web sends version instead of baseVersion: gate fails', async (t) => {
    const mutated = WEB_TEXT.replace(
        'body: { content, baseVersion: nextBase },',
        'body: { content, version: nextBase },',
    );
    assert.ok(mutated.includes('body: { content, version: nextBase }'), 'the historical drift body was reproduced');
    const web = await collectWebObservationsFromSource(mutated, { tmpDir: tempDir(t), draftStoreHref: DRAFT_STORE_HREF });
    const issues = findDraftWireIssues({ fixture: FIXTURE, spring: SPRING, android: ANDROID, web });
    assert.deepEqual(issues, [
        'WEB_FIELD_EXTRA: putDraftBody sends unknown version',
        'WEB_FIELD_MISSING: putDraftBody does not send baseVersion',
    ], 'the original silent lock loss must be caught');
});

test('mutation 5 — an unparsable side fails loudly instead of being skipped', () => {
    const renamedFn = ANDROID_CODEC_TEXT.replace('fun draftMutationBody(', 'fun draftMutationBodyV2(');
    const android = collectAndroidObservations(renamedFn, ANDROID_CLIENT_TEXT);
    assert.equal(android.bodies.putDraftBody, null, 'the anchor is gone');
    assert.ok(
        findDraftWireIssues({ fixture: FIXTURE, spring: SPRING, android, web: null }).some((issue) => issue.startsWith('UNPARSABLE_ANDROID_BODY')),
        'a moved/renamed builder must be UNPARSABLE, never skipped',
    );

    const noDtos = SPRING_DTO_TEXT.replace(/data class /gu, 'class ');
    const spring = collectSpringObservations(noDtos, SPRING_CONTROLLER_TEXT);
    assert.equal(spring.dto.size, 0);
    assert.ok(
        findDraftWireIssues({ fixture: FIXTURE, spring, android: ANDROID, web: null }).some((issue) => issue.startsWith('UNPARSABLE_SPRING_DTOS')),
        'a DTO file that stops parsing must be UNPARSABLE, never skipped',
    );
});
