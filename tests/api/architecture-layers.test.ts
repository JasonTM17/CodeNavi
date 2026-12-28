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
const NARROW_SOURCE_REPOSITORIES = [
    'contest/repository/contest-repository.ts',
    'game/repository/game-repository.ts',
    'leaderboard/repository/leaderboard-repository.ts',
];
const RAW_SOURCE_TYPE_PATTERN = /\b(?:records|problems)\s*:\s*CollectionLike\b/;
const RAW_SOURCE_WIRING_PATTERN =
    /(?:records|problems)\s*:\s*(?:this\.)?[^,\n]*(?:\.repository\.(?:records|problems)|\.collection\s*\()/;
const FOREIGN_RECORD_COLLECTION_PATTERN = /\.collection\(\s*['"](?:records|problems)['"]\s*\)/;
const FOREIGN_RECORD_SCHEMA_PATTERN = /'codenavi\.(?:purpose|lifecycle|verdict|mode|stars|createdAt)'/;
const GENERIC_READ_METHOD_PATTERN = /\b(?:find|findOne)\s*\(/;
const NAMED_RECORD_READ_METHODS = [
    'finishedSubmitRecords',
    'hasSolvedSubmission',
    'hasSubmission',
    'acceptedStarRows',
    'scoreboardRecords',
    'finishedCampaignRecords',
];
const NAMED_PROBLEM_READ_METHODS = ['publicProblemIds'];
const NARROW_RECORD_SOURCE_PATTERN =
    /\brecords\s*:\s*(?:SubmissionRecordReadPort|ContestRecordReadPort|GameRecordReadPort|LeaderboardRecordReadPort)\b/;
const EXPECTED_RECORD_SOURCE_PORTS: Record<string, RegExp> = {
    'contest/repository/contest-repository.ts': /\brecords\s*:\s*ContestRecordReadPort\b/,
    'game/repository/game-repository.ts': /\brecords\s*:\s*GameRecordReadPort\b/,
    'leaderboard/repository/leaderboard-repository.ts': /\brecords\s*:\s*LeaderboardRecordReadPort\b/,
};
const NARROW_PROBLEM_SOURCE_PATTERN = /\bproblems\s*:\s*ProblemReadPort\b/;

interface LayerExpectation {
    http: boolean;
}

// Expanded as each planned context slice is completed; an unfinished context is
// deliberately absent rather than weakening the invariant for completed slices.
const LAYERED_CONTEXTS: Record<string, LayerExpectation> = {
    catalog: { http: true },
    audit: { http: true },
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

test('context roots expose only a thin http.ts entry facade', () => {
    for (const context of Object.keys(LAYERED_CONTEXTS)) {
        const root = resolve(CONTEXTS_ROOT, context);
        const rootFiles = readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .sort();
        assert.deepEqual(rootFiles, ['http.ts'], `${context}/ root must contain only http.ts`);
        const source = readFileSync(resolve(root, 'http.ts'), 'utf8');
        assert.ok(source.split(/\r?\n/).length <= 5, `${context}/http.ts must stay a thin re-export facade`);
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

test('contest, game and leaderboard read sources come only from purpose-specific read ports', () => {
    const ports = readFileSync(resolve(CONTEXTS_ROOT, '../platform/contracts/ports.ts'), 'utf8');
    assert.match(ports, /export interface SubmissionRecordReadPort\b/);
    assert.match(ports, /export interface ProblemReadPort\b/);
    assert.match(ports, /export interface CatalogQueryPort\b/);
    assert.match(
        ports,
        /export type ContestRecordReadPort\s*=\s*Pick<SubmissionRecordReadPort,\s*'scoreboardRecords'\s*>/,
    );
    assert.match(
        ports,
        /export type GameRecordReadPort\s*=\s*Pick<\s*SubmissionRecordReadPort,\s*'finishedCampaignRecords'\s*\|\s*'weeklyCampaignRecords'\s*>/,
    );
    assert.match(
        ports,
        /export type LeaderboardRecordReadPort\s*=\s*Pick<\s*SubmissionRecordReadPort,\s*'finishedSubmitRecords'\s*\|\s*'hasSolvedSubmission'\s*\|\s*'hasSubmission'\s*\|\s*'acceptedStarRows'\s*>/,
    );
    const recordPortBody = (ports.match(/export interface SubmissionRecordReadPort\b[^{]*\{([\s\S]*?)\n\}/) || [])[1] || '';
    for (const method of NAMED_RECORD_READ_METHODS) {
        assert.match(recordPortBody, new RegExp(`\\b${method}\\s*\\(`), `SubmissionRecordReadPort must expose ${method}`);
    }
    assert.doesNotMatch(
        recordPortBody,
        GENERIC_READ_METHOD_PATTERN,
        'SubmissionRecordReadPort must not expose generic find/findOne queries',
    );
    const problemPortBody = (ports.match(/export interface ProblemReadPort\b[^{]*\{([\s\S]*?)\n\}/) || [])[1] || '';
    for (const method of NAMED_PROBLEM_READ_METHODS) {
        assert.match(problemPortBody, new RegExp(`\\b${method}\\s*\\(`), `ProblemReadPort must expose ${method}`);
    }
    assert.doesNotMatch(
        problemPortBody,
        GENERIC_READ_METHOD_PATTERN,
        'ProblemReadPort must not expose generic find/findOne queries',
    );

    const submissionRepository = readFileSync(resolve(CONTEXTS_ROOT, 'submission/repository/submission-repository.ts'), 'utf8');
    assert.match(submissionRepository, /class SubmissionRepository implements SubmissionRecordReadPort\b/);
    for (const method of NAMED_RECORD_READ_METHODS) {
        assert.match(submissionRepository, new RegExp(`\\b${method}\\s*\\(`), `submission repository must own ${method}`);
    }
    const catalogRepository = readFileSync(resolve(CONTEXTS_ROOT, 'catalog/repository/catalog-repository.ts'), 'utf8');
    assert.match(catalogRepository, /class CatalogRepository implements ProblemReadPort, CatalogQueryPort\b/);
    for (const method of NAMED_PROBLEM_READ_METHODS) {
        assert.match(catalogRepository, new RegExp(`\\b${method}\\s*\\(`), 'catalog repository must own publicProblemIds');
    }
    assert.match(catalogRepository, /\bcatalogQuery\s*\(/, 'catalog repository must implement CatalogQueryPort');

    for (const relative of NARROW_SOURCE_REPOSITORIES) {
        const source = readFileSync(resolve(CONTEXTS_ROOT, relative), 'utf8');
        assert.doesNotMatch(source, RAW_SOURCE_TYPE_PATTERN, `${relative} still types a read source as CollectionLike`);
        assert.doesNotMatch(source, /\bsources\.(?:records|problems)\b[^\n]*CollectionLike/, relative);
        assert.match(
            source,
            EXPECTED_RECORD_SOURCE_PORTS[relative],
            `${relative} must read records through its narrow read port`,
        );
        assert.doesNotMatch(
            source,
            FOREIGN_RECORD_COLLECTION_PATTERN,
            `${relative} must not open the records or problems collections`,
        );
        assert.doesNotMatch(
            source,
            FOREIGN_RECORD_SCHEMA_PATTERN,
            `${relative} must not encode submission record schema filters; those belong to SubmissionRepository`,
        );
    }
    const leaderboard = readFileSync(resolve(CONTEXTS_ROOT, 'leaderboard/repository/leaderboard-repository.ts'), 'utf8');
    assert.match(leaderboard, NARROW_PROBLEM_SOURCE_PATTERN, 'leaderboard must read problems through ProblemReadPort');

    const application = readFileSync(resolve(CONTEXTS_ROOT, '../application/codenavi-service.ts'), 'utf8');
    assert.doesNotMatch(application, RAW_SOURCE_WIRING_PATTERN, 'composition root must not wire raw repository collections into contexts');
    assert.doesNotMatch(
        application,
        /as unknown as CollectionLike<any>/,
        'contest must receive the typed submission read port without a raw collection cast',
    );
    assert.match(application, /const submissionRecordRead:\s*SubmissionRecordReadPort = this\.submissionContext\.repository;/);
    assert.match(application, /const problemRead:\s*ProblemReadPort = this\.catalogContext\.repository;/);
    assert.equal(
        (application.match(/\brecords:\s*submissionRecordRead\b/g) || []).length,
        3,
        'leaderboard, contest and game must all receive the submission read port',
    );
    assert.equal(
        (application.match(/\bproblems:\s*problemRead\b/g) || []).length,
        1,
        'leaderboard must receive the catalog problem read port',
    );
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

    assert.match('records: CollectionLike<any>;', RAW_SOURCE_TYPE_PATTERN);
    assert.match('problems: CollectionLike<any>;', RAW_SOURCE_TYPE_PATTERN);
    assert.doesNotMatch('records: SubmissionRecordReadPort;', RAW_SOURCE_TYPE_PATTERN);
    assert.doesNotMatch('problems: ProblemReadPort;', RAW_SOURCE_TYPE_PATTERN);

    assert.match('records: this.submissionContext.repository.records,', RAW_SOURCE_WIRING_PATTERN);
    assert.match('problems: this.catalogContext.repository.problems,', RAW_SOURCE_WIRING_PATTERN);
    assert.match("records: store.collection('records'),", RAW_SOURCE_WIRING_PATTERN);
    assert.doesNotMatch('records: submissionRecordRead,', RAW_SOURCE_WIRING_PATTERN);
    assert.doesNotMatch('problems: problemRead,', RAW_SOURCE_WIRING_PATTERN);

    assert.match("this.store.collection('records')", FOREIGN_RECORD_COLLECTION_PATTERN);
    assert.match("this.store.collection('problems')", FOREIGN_RECORD_COLLECTION_PATTERN);
    assert.doesNotMatch('this.problems.find({ domainId })', FOREIGN_RECORD_COLLECTION_PATTERN);

    assert.match("'codenavi.purpose': 'submit'", FOREIGN_RECORD_SCHEMA_PATTERN);
    assert.match("'codenavi.lifecycle': 'finished'", FOREIGN_RECORD_SCHEMA_PATTERN);
    assert.match("'codenavi.verdict': 'AC'", FOREIGN_RECORD_SCHEMA_PATTERN);
    assert.doesNotMatch('this.sources.records.finishedSubmitRecords(domainId)', FOREIGN_RECORD_SCHEMA_PATTERN);

    assert.match('find(filter)', GENERIC_READ_METHOD_PATTERN);
    assert.match('findOne(filter)', GENERIC_READ_METHOD_PATTERN);
    assert.doesNotMatch('finishedSubmitRecords(domainId)', GENERIC_READ_METHOD_PATTERN);

    assert.match('records: SubmissionRecordReadPort;', NARROW_RECORD_SOURCE_PATTERN);
    assert.match('records: ContestRecordReadPort;', NARROW_RECORD_SOURCE_PATTERN);
    assert.match('records: GameRecordReadPort;', NARROW_RECORD_SOURCE_PATTERN);
    assert.match('records: LeaderboardRecordReadPort;', NARROW_RECORD_SOURCE_PATTERN);
    assert.doesNotMatch('records: CollectionLike<any>;', NARROW_RECORD_SOURCE_PATTERN);
    assert.match('problems: ProblemReadPort;', NARROW_PROBLEM_SOURCE_PATTERN);
    assert.doesNotMatch('problems: CollectionLike<any>;', NARROW_PROBLEM_SOURCE_PATTERN);
});
