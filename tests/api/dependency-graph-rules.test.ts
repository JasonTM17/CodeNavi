import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import domain, { contest, leaderboard, archive, progression } from '../../apps/api/src/domain/bridge.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';
import type { SubmissionRecordReadPort } from '../../apps/api/src/platform/contracts/ports.ts';
import * as gateModule from '../../infra/scripts/gates/boundaries.mjs';
import {
    API_SRC,
    ARCH_RULE_CATALOG,
    MONGO_DRIVER_PACKAGES,
    REPO_ROOT,
    buildImportGraph,
    checkDomainBridgePurity,
    evaluateArchitectureRules,
    extractSpecifiers,
    findCreateRequireCalls,
    findStronglyConnectedComponents,
    moduleIdAdjacency,
} from './import-graph-helper.ts';
import type { ImportGraph } from './import-graph-helper.ts';

/**
 * Explicit SCC baseline for the real apps/api/src import graph, measured on the
 * working tree at Phase 21 authoring and cross-checked with
 * `node infra/scripts/gates/boundaries.mjs` ("Import-cycle gate passed: 0 dependency cycles
 * across 249 source modules"). Any SCC found on the real tree that is not listed here
 * is a NEW dependency cycle and fails TC-21.
 */
const KNOWN_SCC_BASELINE: readonly (readonly string[])[] = [];

const NARROW_CONSUMER_METHODS = {
    contest: ['scoreboardRecords'],
    game: ['finishedCampaignRecords', 'weeklyCampaignRecords'],
    leaderboard: ['finishedSubmitRecords', 'hasSolvedSubmission', 'hasSubmission', 'acceptedStarRows'],
} as const;

type ContestRecordReadPort = Pick<SubmissionRecordReadPort, (typeof NARROW_CONSUMER_METHODS.contest)[number]>;
type GameRecordReadPort = Pick<SubmissionRecordReadPort, (typeof NARROW_CONSUMER_METHODS.game)[number]>;
type LeaderboardRecordReadPort = Pick<SubmissionRecordReadPort, (typeof NARROW_CONSUMER_METHODS.leaderboard)[number]>;

const ALL_SEVEN_PORT_METHODS = [...new Set([
    ...NARROW_CONSUMER_METHODS.contest,
    ...NARROW_CONSUMER_METHODS.game,
    ...NARROW_CONSUMER_METHODS.leaderboard,
])].sort();

function writeTree(rootDir: string, files: Record<string, string>): void {
    for (const [rel, content] of Object.entries(files)) {
        const target = join(rootDir, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
    }
}

function tempRepo(t: import('node:test').TestContext, files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'cn-arch-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeTree(dir, files);
    return dir;
}

function buildTempGraph(dir: string, sub = 'apps'): ImportGraph {
    return buildImportGraph({ paths: [join(dir, sub)], rootDir: dir });
}

function violationsOn(graph: ImportGraph, fromSuffix: string, specifier: string) {
    return evaluateArchitectureRules(graph).filter((v) => v.from.endsWith(fromSuffix) && v.specifier === specifier);
}

function ruleIdsOn(graph: ImportGraph, fromSuffix: string, specifier: string): string[] {
    return violationsOn(graph, fromSuffix, specifier).map((v) => v.ruleId).sort();
}

// ---------------------------------------------------------------------------
// 1. Domain .d.cts / bridge contract (no second facade)
// ---------------------------------------------------------------------------

test('the five .d.cts declarations exist and bridge.ts is the single domain createRequire point', () => {
    const domainDir = resolve(REPO_ROOT, API_SRC, 'domain');
    const pairs = [
        { module: 'validation.cjs', declaration: 'validation.d.cts', typed: domain },
        { module: 'contest.cjs', declaration: 'contest.d.cts', typed: contest },
        { module: 'leaderboard.cjs', declaration: 'leaderboard.d.cts', typed: leaderboard },
        { module: 'archive.cjs', declaration: 'archive.d.cts', typed: archive },
        { module: 'progression.cjs', declaration: 'progression.d.cts', typed: progression },
    ] as const;

    const requireCjs = createRequire(import.meta.url);
    for (const pair of pairs) {
        assert.ok(existsSync(join(domainDir, pair.module)), `missing ${pair.module}`);
        assert.ok(existsSync(join(domainDir, pair.declaration)), `missing ${pair.declaration}`);
        const runtime = requireCjs(`../../apps/api/src/domain/${pair.module}`);
        assert.equal(pair.typed, runtime, `bridge.ts must return the exact ${pair.module} runtime object, not a second facade copy`);

        // Cross-check named export keys against the .d.cts body (same contract domain-contract.test.ts enforces).
        const text = readFileSync(join(domainDir, pair.declaration), 'utf8');
        const start = text.indexOf('declare const ');
        const end = text.lastIndexOf('export = ');
        assert.ok(start !== -1 && end > start, `${pair.declaration} is well formed`);
        const body = text.slice(start, end).replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
        const declared = [...new Set([...body.matchAll(/^\s{4}(?:readonly )?([A-Za-z_][\w]*)\s*[(:]/gm)].map((m) => m[1]))].sort();
        assert.deepEqual(declared, Object.keys(runtime).sort(), `${pair.declaration} named exports match runtime`);
    }

    const bridgeSource = readFileSync(join(domainDir, 'bridge.ts'), 'utf8');
    assert.equal(bridgeSource.includes('export default domain;'), true);
    assert.equal(bridgeSource.includes('export { contest, leaderboard, archive, progression };'), true);

    // AST scan across every domain file: createRequire only in bridge.ts, bridge edges load the 5 .cjs modules.
    const graph = buildImportGraph({ paths: [domainDir], rootDir: REPO_ROOT });
    const createRequireSites = graph.files.flatMap((file) =>
        findCreateRequireCalls(readFileSync(join(REPO_ROOT, file), 'utf8'), file),
    );
    assert.deepEqual(createRequireSites.map((s) => s.file), [`${API_SRC}/domain/bridge.ts`]);

    const purity = checkDomainBridgePurity(graph);
    assert.deepEqual(purity.problems, []);
    assert.equal(purity.ok, true);
    assert.deepEqual(
        purity.bridgeRequireEdges.map((e) => e.targetFile).sort(),
        pairs.map((p) => `${API_SRC}/domain/${p.module}`).sort(),
    );
    assert.deepEqual(evaluateArchitectureRules(graph), [], 'domain/ (including bridge.ts) breaks zero gate or TC-21 rules');

    // Confirm domain-contract.test.ts itself pins this same bridge and runtime identity check.
    const contractTest = readFileSync(join(REPO_ROOT, 'tests/api/domain-contract.test.ts'), 'utf8');
    assert.match(contractTest, /domain\/bridge\.ts/);
    for (const pair of pairs) {
        assert.ok(contractTest.includes(pair.module) && contractTest.includes(pair.declaration));
    }
    assert.match(contractTest, /assert\.equal\(facade\.typed, runtime/);
});

test('AST extraction sees real import forms and ignores comments or string-literal decoys', () => {
    const sample = [
        '// import { Fake } from "mongodb";',
        'const decoy = \'import x from "pg"\';',
        'import type { P } from "./dto.ts";',
        'import { a } from "./a.ts";',
        'export { b } from "./b.ts";',
        'const dyn = import("./dyn.ts");',
        'const c = require("./c.cjs");',
        'import { createRequire } from "node:module";',
        'const req = createRequire(import.meta.url);',
        'req("./bridge-target.cjs");',
        'type T = typeof import("./typed.cjs");',
    ].join('\n');
    const specs = extractSpecifiers(sample, 'apps/api/src/domain/probe.ts');
    const bySpec = new Map(specs.map((s) => [s.specifier, s]));
    for (const expected of ['./a.ts', './b.ts', './dyn.ts', './c.cjs', './bridge-target.cjs', './dto.ts', './typed.cjs']) {
        assert.ok(bySpec.has(expected), `AST missed ${expected}`);
    }
    assert.ok(!specs.some((s) => s.specifier === 'mongodb'), 'commented import must not create an edge');
    assert.ok(!specs.some((s) => s.specifier === 'pg'), 'string-literal decoy must not create an edge');
    assert.equal(bySpec.get('./dto.ts')?.isTypeOnly, true);
    assert.equal(bySpec.get('./b.ts')?.kind, 'export-from');
    assert.equal(bySpec.get('./bridge-target.cjs')?.viaCreateRequire, true);
});

// ---------------------------------------------------------------------------
// 2. TC-21 fixtures: exact rule IDs + exact edges on isolated OS temp trees
// ---------------------------------------------------------------------------

test('TC-21 negative 1: controller importing/calling DB driver or repository is rejected on exact edges', (t) => {
    const ctrl = `${API_SRC}/contexts/game/controller/bad-db-controller.ts`;
    const reqCtrl = `${API_SRC}/contexts/game/controller/bad-dynamic-controller.ts`;
    const dir = tempRepo(t, {
        [ctrl]: [
            "import { MongoClient } from 'mongodb';",
            "import { GameRepository } from '../repository/game-repository.ts';",
            "import { store } from '../../../platform/store.ts';",
            'export async function run(client: MongoClient) { return GameRepository && store && client; }',
        ].join('\n'),
        [reqCtrl]: [
            "export async function load() { return import('mysql2'); }",
        ].join('\n'),
        [`${API_SRC}/contexts/game/repository/game-repository.ts`]: 'export class GameRepository {}',
        [`${API_SRC}/contexts/game/service/game-service.ts`]: 'export class GameService {}',
        [`${API_SRC}/platform/store.ts`]: 'export const store = {};',
    });
    const graph = buildTempGraph(dir);

    assert.deepEqual(ruleIdsOn(graph, ctrl, 'mongodb'), ['controller-no-db-driver']);
    const mongoV = violationsOn(graph, ctrl, 'mongodb')[0];
    assert.equal(mongoV.to, 'external:mongodb');
    assert.ok(mongoV.line > 0 && mongoV.message.includes(ctrl) && mongoV.message.includes('mongodb'));

    assert.deepEqual(ruleIdsOn(graph, ctrl, '../repository/game-repository.ts'), [
        'context-controller-no-persistence',
        'controller-no-repository-import',
    ]);
    assert.deepEqual(ruleIdsOn(graph, ctrl, '../../../platform/store.ts'), [
        'context-controller-no-persistence',
        'controller-no-db-driver',
    ]);
    assert.deepEqual(ruleIdsOn(graph, reqCtrl, 'mysql2'), ['controller-no-db-driver']);
    assert.equal(violationsOn(graph, ctrl, 'mysql2').length, 0, 'violation belongs to exact source file');
});

test('TC-21 negative 2: domain importing transport or mongodb is rejected on exact edges (supplement closes npm blind spot)', (t) => {
    const transportDom = `${API_SRC}/domain/bad-transport.ts`;
    const httpDom = `${API_SRC}/domain/bad-http.ts`;
    const mongoDom = `${API_SRC}/domain/bad-mongo.cjs`;
    const dir = tempRepo(t, {
        [transportDom]: "import { ApiContext } from '../transport/api-context.ts';\nexport const x = ApiContext;",
        [httpDom]: "import express from 'express';\nimport http from 'node:http';\nexport default [express, http];",
        [mongoDom]: "const { MongoClient } = require('mongodb');\nmodule.exports = { MongoClient };",
        [`${API_SRC}/transport/api-context.ts`]: 'export class ApiContext {}',
    });
    const graph = buildTempGraph(dir);

    assert.deepEqual(ruleIdsOn(graph, transportDom, '../transport/api-context.ts'), ['domain-no-transport', 'domain-pure']);
    assert.deepEqual(ruleIdsOn(graph, httpDom, 'express'), ['domain-no-transport']);
    assert.deepEqual(ruleIdsOn(graph, httpDom, 'node:http'), ['domain-no-transport']);
    assert.deepEqual(ruleIdsOn(graph, mongoDom, 'mongodb'), ['domain-no-mongo-driver']);
    assert.equal(violationsOn(graph, mongoDom, 'mongodb')[0].to, 'external:mongodb');

    // Proof that the gate-only evaluator alone cannot see bare npm driver/transport imports
    // (domain-pure checks `to.startsWith('apps/api/src')`), while our supplemental rules catch them.
    const gateOnly = evaluateArchitectureRules(graph, { supplemental: false });
    assert.ok(gateOnly.some((v) => v.specifier === '../transport/api-context.ts' && v.ruleId === 'domain-pure'));
    assert.ok(!gateOnly.some((v) => v.specifier === 'mongodb' || v.specifier === 'express'));
});

test('TC-21 negative 3: cross-context repository import is flagged and A->B->C->A plus self-loop cycles are found', (t) => {
    const gameSvc = `${API_SRC}/contexts/game/service/game-service.ts`;
    const contestCtrl = `${API_SRC}/contexts/contest/controller/contest-controller.ts`;
    const dir = tempRepo(t, {
        [gameSvc]: "import { CatalogRepository } from '../../catalog/repository/catalog-repository.ts';\nexport const r = CatalogRepository;",
        [`${API_SRC}/contexts/catalog/repository/catalog-repository.ts`]: 'export class CatalogRepository {}',
        [`${API_SRC}/contexts/game/repository/game-repository.ts`]: 'export class GameRepository {}',
        [contestCtrl]: "import { GameRepository } from '../../game/repository/game-repository.ts';\nexport const r = GameRepository;",
        [`${API_SRC}/application/cycle-a.ts`]: "import { b } from './cycle-b.ts';\nexport const a = () => b;",
        // Mixed import kind on cycle edge: re-export + dynamic import still close the dependency cycle.
        [`${API_SRC}/application/cycle-b.ts`]: "export { a } from './cycle-c.ts'; export const b = 1;",
        [`${API_SRC}/application/cycle-c.ts`]: "import { a } from './cycle-a.ts';\nexport const c = a;",
        [`${API_SRC}/application/self-loop.ts`]: "import { s } from './self-loop.ts';\nexport const s = 1;",
    });
    const graph = buildTempGraph(dir);

    assert.deepEqual(ruleIdsOn(graph, gameSvc, '../../catalog/repository/catalog-repository.ts'), ['context-no-siblings']);
    assert.deepEqual(ruleIdsOn(graph, contestCtrl, '../../game/repository/game-repository.ts'), [
        'context-no-siblings',
        'controller-no-repository-import',
    ]);

    const expectedCycles = [
        [`${API_SRC}/application/cycle-a.ts`, `${API_SRC}/application/cycle-b.ts`, `${API_SRC}/application/cycle-c.ts`],
        [`${API_SRC}/application/self-loop.ts`],
    ];
    assert.deepEqual(findStronglyConnectedComponents(graph), expectedCycles);
    const moduleCycles = findStronglyConnectedComponents(moduleIdAdjacency(graph));
    assert.deepEqual(moduleCycles, expectedCycles.map((scc) => scc.map((f) => f.replace(/\.ts$/, ''))));

    // Boundary rules themselves have nothing to say about intra-application edges: SCC detects them independently.
    const cycleEdgesViolations = evaluateArchitectureRules(graph).filter((v) => v.from.startsWith(`${API_SRC}/application/`));
    assert.deepEqual(cycleEdgesViolations, []);
});

test('TC-21 positive: controller -> service -> narrow port <- repository passes with 0 violations and 0 cycles', async (t) => {
    const dir = tempRepo(t, {
        [`${API_SRC}/platform/contracts/ports.ts`]: [
            'export interface SubmissionRecordReadPort {',
            '  scoreboardRecords(domainId: string, contest: any): Promise<any[]>;',
            '  finishedCampaignRecords(domainId: string, uid: number, pillars: string[]): Promise<any[]>;',
            '  weeklyCampaignRecords(domainId: string, modes: string[], problemIds: number[], start: Date, end: Date): Promise<any[]>;',
            '  finishedSubmitRecords(domainId: string): Promise<any[]>;',
            '  hasSolvedSubmission(domainId: string, uid: number, problemId: number): Promise<any | null>;',
            '  hasSubmission(domainId: string, uid: number, problemId: number): Promise<any | null>;',
            '  acceptedStarRows(domainId: string, uid: number, problemId: number): Promise<any[]>;',
            '}',
            "export type ContestRecordReadPort = Pick<SubmissionRecordReadPort, 'scoreboardRecords'>;",
        ].join('\n'),
        [`${API_SRC}/contexts/submission/repository/submission-repository.ts`]: [
            "import type { ContestRecordReadPort } from '../../../platform/contracts/ports.ts';",
            'export class SubmissionRepository implements ContestRecordReadPort {',
            '  async scoreboardRecords(domainId: string, contest: any) { return [{ domainId, pids: contest.problemIds }]; }',
            '}',
        ].join('\n'),
        [`${API_SRC}/contexts/contest/service/contest-service.ts`]: [
            "import type { ContestRecordReadPort } from '../../../platform/contracts/ports.ts';",
            'export class ContestService {',
            '  private readonly records: ContestRecordReadPort;',
            '  constructor(records: ContestRecordReadPort) { this.records = records; }',
            '  scoreboard(domainId: string, contest: any) { return this.records.scoreboardRecords(domainId, contest); }',
            '}',
        ].join('\n'),
        [`${API_SRC}/contexts/contest/controller/contest-controller.ts`]: [
            "import { ContestService } from '../service/contest-service.ts';",
            'export function scoreboardHandler(service: ContestService, domainId: string, contest: any) {',
            '  return service.scoreboard(domainId, contest);',
            '}',
        ].join('\n'),
        [`${API_SRC}/application/wire.ts`]: [
            "import { SubmissionRepository } from '../contexts/submission/repository/submission-repository.ts';",
            "import { ContestService } from '../contexts/contest/service/contest-service.ts';",
            "import { scoreboardHandler } from '../contexts/contest/controller/contest-controller.ts';",
            'const repo = new SubmissionRepository();',
            'const service = new ContestService(repo);',
            'export const handler = () => scoreboardHandler(service, "d", { problemIds: [1] });',
        ].join('\n'),
    });
    const graph = buildTempGraph(dir);
    assert.deepEqual(evaluateArchitectureRules(graph), []);
    assert.deepEqual(findStronglyConnectedComponents(graph), []);

    // Service depends on the narrow port as a type-only edge, and never imports repository/ or driver.
    const serviceEdges = graph.edges.filter((e) => e.from.endsWith('contest/service/contest-service.ts'));
    assert.deepEqual(serviceEdges.map((e) => e.boundaryTo), [`${API_SRC}/platform/contracts/ports`]);
    assert.equal(serviceEdges[0].isTypeOnly, true);

    // Behaviour: two distinct narrow-port repository implementations return identical results for supported queries.
    const fixtureDir = join(dir, `${API_SRC}/contexts/submission/repository`);
    writeTree(fixtureDir, {
        'fixture-impls.ts': [
            'export interface Row { _id: string; domainId: string; pid: number; createdAt: string }',
            'export interface NarrowContestPort { scoreboardRecords(domainId: string, contest: { problemIds: number[] }): Promise<Row[]> }',
            'function matches(rows: Row[], domainId: string, problemIds: number[]): Row[] {',
            '  return rows.filter((r) => r.domainId === domainId && problemIds.includes(r.pid)).sort((a, b) => a._id.localeCompare(b._id));',
            '}',
            'export class ArrayRecordRepository implements NarrowContestPort {',
            '  private readonly rows: Row[];',
            '  constructor(rows: Row[]) { this.rows = rows; }',
            '  async scoreboardRecords(domainId: string, contest: { problemIds: number[] }): Promise<Row[]> { return matches(this.rows, domainId, contest.problemIds); }',
            '}',
            'export class MapRecordRepository implements NarrowContestPort {',
            '  private readonly byDomain = new Map<string, Row[]>();',
            '  constructor(rows: Row[]) { for (const r of rows) this.byDomain.set(r.domainId, [...(this.byDomain.get(r.domainId) ?? []), r]); }',
            '  async scoreboardRecords(domainId: string, contest: { problemIds: number[] }): Promise<Row[]> { return matches(this.byDomain.get(domainId) ?? [], domainId, contest.problemIds); }',
            '}',
        ].join('\n'),
    });
    const fixtureModulePath = join(fixtureDir, 'fixture-impls.ts');
    const mod = (await import(pathToFileURL(fixtureModulePath).href)) as {
        ArrayRecordRepository: new (rows: Array<Record<string, unknown>>) => ContestRecordReadPort;
        MapRecordRepository: new (rows: Array<Record<string, unknown>>) => ContestRecordReadPort;
    };
    const seed = [
        { _id: 'r2', domainId: 'd', pid: 2, createdAt: '2026-12-21' },
        { _id: 'r1', domainId: 'd', pid: 1, createdAt: '2026-12-20' },
        { _id: 'r3', domainId: 'other', pid: 1, createdAt: '2026-12-22' },
    ];
    const implA: ContestRecordReadPort = new mod.ArrayRecordRepository(seed);
    const implB: ContestRecordReadPort = new mod.MapRecordRepository(seed);
    const resA = await implA.scoreboardRecords('d', { problemIds: [1, 2] });
    const resB = await implB.scoreboardRecords('d', { problemIds: [1, 2] });
    assert.deepEqual(resA, resB);
    assert.deepEqual((resA as Array<{ _id: string }>).map((r) => r._id), ['r1', 'r2']);

    // A minimal test double with ONLY the narrow method satisfies ContestRecordReadPort structurally.
    const minimalFake: ContestRecordReadPort = { scoreboardRecords: async () => [] };
    assert.deepEqual(await minimalFake.scoreboardRecords('d', {}), []);
});

// ---------------------------------------------------------------------------
// 3. Narrow port split contract + real SubmissionRepository equivalence
// ---------------------------------------------------------------------------

test('SubmissionRecordReadPort has the exact 7 methods, partitioned disjointly into the 3 narrow ports', () => {
    const source = readFileSync(resolve(REPO_ROOT, API_SRC, 'platform/contracts/ports.ts'), 'utf8');
    const sf = ts.createSourceFile('ports.ts', source, ts.ScriptTarget.Latest, true);
    let methods: string[] = [];
    sf.forEachChild((node) => {
        if (ts.isInterfaceDeclaration(node) && node.name.text === 'SubmissionRecordReadPort') {
            methods = node.members
                .filter((m): m is ts.MethodSignature => ts.isMethodSignature(m) && ts.isIdentifier(m.name))
                .map((m) => (m.name as ts.Identifier).text)
                .sort();
        }
    });
    assert.deepEqual(methods, ALL_SEVEN_PORT_METHODS);
    assert.deepEqual(NARROW_CONSUMER_METHODS.contest, ['scoreboardRecords']);
    assert.deepEqual(NARROW_CONSUMER_METHODS.game, ['finishedCampaignRecords', 'weeklyCampaignRecords']);
    assert.deepEqual(NARROW_CONSUMER_METHODS.leaderboard, [
        'finishedSubmitRecords',
        'hasSolvedSubmission',
        'hasSubmission',
        'acceptedStarRows',
    ]);
});

test('narrow port Pick interfaces backed by SubmissionRepository return equal semantics on two stores and stay minimal', async () => {
    const docs = [
        { _id: 'rec-1', domainId: 'd', uid: 7, pid: 11, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'sql_query', stars: 4, createdAt: new Date('2026-12-21T08:00:00.000Z') } },
        { _id: 'rec-2', domainId: 'd', uid: 7, pid: 11, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'WA', mode: 'sql_query', stars: 0, createdAt: new Date('2026-12-21T09:00:00.000Z') } },
        { _id: 'rec-3', domainId: 'd', uid: 8, pid: 12, codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'function', stars: 2, createdAt: new Date('2026-12-21T10:00:00.000Z') } },
        { _id: 'rec-4', domainId: 'd', uid: 7, pid: 12, codenavi: { purpose: 'run', lifecycle: 'finished', verdict: 'AC', mode: 'function', stars: 0, createdAt: new Date('2026-12-21T11:00:00.000Z') } },
    ];
    const storeA = new MemoryStore();
    const storeB = new MemoryStore();
    for (const doc of docs) {
        // Insert in reverse order on store B so equality cannot come from insertion order.
        await storeA.collection('records').insertOne(structuredClone(doc));
    }
    for (const doc of [...docs].reverse()) {
        await storeB.collection('records').insertOne(structuredClone(doc));
    }

    const repoA: SubmissionRecordReadPort = new SubmissionRepository(storeA);
    const repoB: SubmissionRecordReadPort = new SubmissionRepository(storeB);
    const window = { problemIds: [11, 12], startAt: new Date('2026-12-21T00:00:00.000Z'), endAt: new Date('2026-12-22T00:00:00.000Z') };

    // Each consumer receives ONLY its Pick subset; TypeScript narrows what calls are expressible.
    const contestA: ContestRecordReadPort = repoA;
    const contestB: ContestRecordReadPort = repoB;
    const gameA: GameRecordReadPort = repoA;
    const gameB: GameRecordReadPort = repoB;
    const boardA: LeaderboardRecordReadPort = repoA;
    const boardB: LeaderboardRecordReadPort = repoB;

    assert.deepEqual(await contestA.scoreboardRecords('d', window), await contestB.scoreboardRecords('d', window));
    assert.deepEqual(
        (await contestA.scoreboardRecords('d', window)).map((r: any) => r._id).sort(),
        ['rec-1', 'rec-2', 'rec-3'],
    );

    assert.deepEqual(
        await gameA.finishedCampaignRecords('d', 7, ['sql_query']),
        await gameB.finishedCampaignRecords('d', 7, ['sql_query']),
    );
    assert.deepEqual(
        await gameA.weeklyCampaignRecords('d', ['sql_query'], [11], new Date('2026-12-21T00:00:00.000Z'), new Date('2026-12-22T00:00:00.000Z')),
        await gameB.weeklyCampaignRecords('d', ['sql_query'], [11], new Date('2026-12-21T00:00:00.000Z'), new Date('2026-12-22T00:00:00.000Z')),
    );

    for (const fn of [
        (p: LeaderboardRecordReadPort) => p.finishedSubmitRecords('d'),
        (p: LeaderboardRecordReadPort) => p.hasSolvedSubmission('d', 7, 11),
        (p: LeaderboardRecordReadPort) => p.acceptedStarRows('d', 7, 11),
    ]) {
        assert.deepEqual(await fn(boardA), await fn(boardB));
    }
    // hasSubmission uses unordered findOne (consumer only tests truthiness): assert presence parity,
    // not which of several matching docs an unordered findOne returns after reversed insertion order.
    assert.equal(Boolean(await boardA.hasSubmission('d', 7, 11)), Boolean(await boardB.hasSubmission('d', 7, 11)));
    assert.equal(Boolean(await boardA.hasSubmission('d', 7, 11)), true);
    assert.equal(await boardA.hasSubmission('d', 999, 11), null);
    assert.equal(await boardB.hasSubmission('d', 999, 11), null);

    // Detached methods lose `this` on prototype methods; binding restores it (compatibility note).
    const detachedBound = repoA.scoreboardRecords.bind(repoA);
    assert.deepEqual(await detachedBound('d', window), await contestA.scoreboardRecords('d', window));
});

// ---------------------------------------------------------------------------
// 4. Real tree purity + full import graph SCC baseline + doc coverage
// ---------------------------------------------------------------------------

test('real domain and context controllers have zero forbidden persistence/transport/mongodb import edges', () => {
    const domainDir = resolve(REPO_ROOT, API_SRC, 'domain');
    const domainGraph = buildImportGraph({ paths: [domainDir], rootDir: REPO_ROOT });
    assert.ok(domainGraph.edges.length > 0, 'domain AST extractor must observe real require/bridge edges');
    for (const e of domainGraph.edges) {
        if (e.targetKind === 'external') {
            assert.ok(!MONGO_DRIVER_PACKAGES.has(e.externalPackage ?? ''), `domain imports mongo package: ${e.specifier}`);
        } else {
            assert.ok(!e.boundaryTo?.startsWith(`${API_SRC}/transport`), `domain imports transport: ${e.from} -> ${e.boundaryTo}`);
            assert.ok(!e.boundaryTo?.startsWith(`${API_SRC}/platform/store`), `domain imports store: ${e.from} -> ${e.boundaryTo}`);
        }
    }
    assert.deepEqual(evaluateArchitectureRules(domainGraph), []);

    const contextsDir = resolve(REPO_ROOT, API_SRC, 'contexts');
    const controllerDirs = readdirSync(contextsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(contextsDir, d.name, 'controller')))
        .map((d) => join(contextsDir, d.name, 'controller'));
    assert.ok(controllerDirs.length >= 9, `expected controller folders for 9 contexts, saw ${controllerDirs.length}`);
    const controllerGraph = buildImportGraph({ paths: controllerDirs, rootDir: REPO_ROOT });
    for (const e of controllerGraph.edges) {
        if (e.targetKind === 'external') {
            assert.ok(!MONGO_DRIVER_PACKAGES.has(e.externalPackage ?? ''), `controller imports mongo driver: ${e.specifier}`);
        } else {
            assert.ok(!e.boundaryTo?.startsWith(`${API_SRC}/platform/store`), `controller imports store: ${e.from} -> ${e.boundaryTo}`);
            assert.ok(!/\/repository(?:\/|$)/.test(e.boundaryTo ?? ''), `controller imports repository: ${e.from} -> ${e.boundaryTo}`);
        }
    }
    assert.deepEqual(evaluateArchitectureRules(controllerGraph), []);
});

test('full real apps/api/src import graph introduces zero SCCs beyond the explicit baseline', () => {
    const graph = buildImportGraph({ paths: [resolve(REPO_ROOT, API_SRC)], rootDir: REPO_ROOT });
    assert.ok(graph.files.length > 100, `expected >100 source modules in apps/api/src, saw ${graph.files.length}`);
    assert.ok(graph.edges.filter((e) => e.targetKind === 'internal').length > 300);

    const baselineKeys = new Set(KNOWN_SCC_BASELINE.map((scc) => JSON.stringify([...scc].sort())));
    const fileSccs = findStronglyConnectedComponents(graph);
    const newFileSccs = fileSccs.filter((scc) => !baselineKeys.has(JSON.stringify(scc)));
    assert.deepEqual(
        newFileSccs,
        [],
        `new import cycles in apps/api/src (files in SCC): ${newFileSccs.map((scc) => scc.join(' -> ')).join('; ')}`,
    );

    const moduleSccs = findStronglyConnectedComponents(moduleIdAdjacency(graph));
    assert.equal(moduleSccs.length, 0, `module-id graph SCCs: ${JSON.stringify(moduleSccs)}`);
});

test('documentation and rule catalog cover every active boundaries.mjs rule plus TC-21 port/bridge specs', () => {
    const activeRules = (gateModule as unknown as { RULES: Array<{ id: string }> }).RULES.map((r) => r.id);
    assert.ok(activeRules.includes('domain-pure') && activeRules.includes('content-no-runtime-import'));
    for (const id of activeRules) {
        assert.ok(ARCH_RULE_CATALOG.some((r) => r.id === id), `rule catalog missing gate rule ${id}`);
    }

    const docPath = resolve(REPO_ROOT, 'docs/dependency-rules-spring-map.md');
    assert.ok(existsSync(docPath), 'docs/dependency-rules-spring-map.md must exist');
    const doc = readFileSync(docPath, 'utf8');
    for (const id of activeRules) {
        assert.ok(doc.includes(`\`${id}\``), `doc missing boundary rule ${id}`);
    }
    for (const needle of ['ContestRecordReadPort', 'GameRecordReadPort', 'LeaderboardRecordReadPort', 'weeklyCampaignRecords', 'domain-pure-bridge-ok', 'controller-no-db-driver', 'domain-no-mongo-driver', 'Tarjan']) {
        assert.ok(doc.includes(needle), `doc missing ${needle}`);
    }
});
