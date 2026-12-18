import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { test } from 'node:test';

const CONTEXTS_ROOT = resolve(import.meta.dirname, '../../apps/api/src/contexts');

const COLLECTION_CONSTRUCTION_PATTERN = /\.collection\s*\(/;
const PERSISTENCE_QUERY_PATTERN = /\.(?:findOne|findOneAndUpdate|updateOne|insertOne|deleteOne|deleteMany|countDocuments)\s*\(/;
const FACADE_EXPORT_PATTERN = /export\s/;
const RECORD_STORE_WIRING_PATTERN = /recordStore:\s*this\.submissionContext\.recordStore/;
const LEGACY_JUDGING_BRIDGE_PATTERN = /LegacySubmissionRecordStore|JudgingSubmissionPort|deps\.submission/;
const RAW_JUDGING_PORT_PATTERN = /CollectionLike|\.records\b|\.operations\b/;

interface LayerExpectation {
    http: boolean;
}

// Expanded as each planned context slice is completed; an unfinished context is
// deliberately absent rather than weakening the invariant for completed slices.
const LAYERED_CONTEXTS: Record<string, LayerExpectation> = {
    catalog: { http: true },
    audit: { http: false },
    leaderboard: { http: true },
    game: { http: true },
    identity: { http: true },
    authoring: { http: true },
    contest: { http: true },
    submission: { http: true },
    judging: { http: true },
};

function sourceFiles(directory: string): string[] {
    if (!existsSync(directory)) return [];
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) return sourceFiles(path);
        return /\.(?:ts|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
    });
}

function substantialModule(directory: string) {
    return sourceFiles(directory).some((file) => readFileSync(file, 'utf8').replace(/\s/g, '').length >= 80);
}

test('completed contexts have real DTO/service/repository layers and HTTP controllers where applicable', () => {
    for (const [context, expectation] of Object.entries(LAYERED_CONTEXTS)) {
        const root = resolve(CONTEXTS_ROOT, context);
        for (const layer of ['dto', 'service', 'repository', ...(expectation.http ? ['controller'] : [])]) {
            const directory = resolve(root, layer);
            assert.ok(existsSync(directory), `${context}/${layer} must exist`);
            assert.ok(substantialModule(directory), `${context}/${layer} must contain a real module, not an empty directory`);
        }
    }
});

test('owned collections are opened only inside repository layers', () => {
    for (const context of Object.keys(LAYERED_CONTEXTS)) {
        const root = resolve(CONTEXTS_ROOT, context);
        for (const file of sourceFiles(root)) {
            const relative = file.slice(root.length + 1).split(sep).join('/');
            if (relative.startsWith('repository/')) continue;
            const source = readFileSync(file, 'utf8');
            assert.doesNotMatch(
                source,
                COLLECTION_CONSTRUCTION_PATTERN,
                `${context}/${relative} leaks collection construction outside repository/`,
            );
            assert.doesNotMatch(
                source,
                PERSISTENCE_QUERY_PATTERN,
                `${context}/${relative} leaks a persistence query outside repository/`,
            );
        }
    }
});

test('legacy context entrypoints remain thin compatibility facades', () => {
    const facades = [
        'catalog/catalog-service.ts',
        'catalog/http.ts',
        'audit/audit-service.ts',
        'leaderboard/leaderboard-service.ts',
        'leaderboard/http.ts',
        'game/game-context.ts',
        'game/http.ts',
        'identity/auth-service.ts',
        'identity/oidc-service.ts',
        'identity/http.ts',
        'authoring/authoring-context.ts',
        'authoring/http.ts',
        'contest/contest-context.ts',
        'contest/http.ts',
        'submission/submission-context.ts',
        'submission/http.ts',
        'judging/judging-context.ts',
        'judging/http.ts',
    ];
    for (const relative of facades) {
        const source = readFileSync(resolve(CONTEXTS_ROOT, relative), 'utf8');
        assert.ok(source.split(/\r?\n/).length <= 5, `${relative} must stay a thin re-export facade`);
        assert.match(source, FACADE_EXPORT_PATTERN);
    }
});

test('judging receives submission persistence only through the narrow record-store port', () => {
    const application = readFileSync(resolve(CONTEXTS_ROOT, '../application/codenavi-service.ts'), 'utf8');
    assert.match(application, RECORD_STORE_WIRING_PATTERN);
    for (const file of sourceFiles(resolve(CONTEXTS_ROOT, 'judging'))) {
        assert.doesNotMatch(
            readFileSync(file, 'utf8'),
            LEGACY_JUDGING_BRIDGE_PATTERN,
            `${file} retains the raw submission bridge`,
        );
    }
    const port = readFileSync(resolve(CONTEXTS_ROOT, 'judging/repository/judging-record-store.ts'), 'utf8');
    assert.doesNotMatch(port, RAW_JUDGING_PORT_PATTERN);
});

test('architecture patterns fire on synthetic violations and stay silent on legal port code', () => {
    assert.match('this.store.collection("records")', COLLECTION_CONSTRUCTION_PATTERN);
    assert.doesNotMatch('this.recordStore.replayReservation(operation)', COLLECTION_CONSTRUCTION_PATTERN);

    for (const method of ['findOne', 'findOneAndUpdate', 'updateOne', 'insertOne', 'deleteOne', 'deleteMany', 'countDocuments']) {
        assert.match(`this.store.${method}({})`, PERSISTENCE_QUERY_PATTERN, method);
    }
    assert.doesNotMatch('this.recordStore.replayReservation(operation)', PERSISTENCE_QUERY_PATTERN);

    assert.match('export { createCatalogService };', FACADE_EXPORT_PATTERN);
    assert.doesNotMatch('const createCatalogService = () => {};', FACADE_EXPORT_PATTERN);
    assert.match('recordStore: this.submissionContext.recordStore', RECORD_STORE_WIRING_PATTERN);
    assert.doesNotMatch('recordStore: this.judgingContext.recordStore', RECORD_STORE_WIRING_PATTERN);

    for (const source of ['LegacySubmissionRecordStore', 'JudgingSubmissionPort', 'deps.submission']) {
        assert.match(source, LEGACY_JUDGING_BRIDGE_PATTERN, source);
    }
    assert.doesNotMatch('this.recordStore.replayReservation(operation)', LEGACY_JUDGING_BRIDGE_PATTERN);

    for (const source of ['CollectionLike', 'this.records', 'this.operations']) {
        assert.match(source, RAW_JUDGING_PORT_PATTERN, source);
    }
    assert.doesNotMatch('this.recordStore.replayReservation(operation)', RAW_JUDGING_PORT_PATTERN);
});
