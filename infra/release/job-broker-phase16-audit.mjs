#!/usr/bin/env node
/**
 * Phase 16 item 0 audit: independent trial job broker (worker-lifecycle-v1 HTTP
 * on 127.0.0.1:0), broker limits, and job-v1 / ResultEnvelopeV1 three-codec
 * fixture agreement (Node reference, Go contract, Python codec).
 *
 * Deterministic output only: no wall-clock timing, random ports, lease tokens
 * or machine paths are stored in the canonical evidence JSON.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/job-broker-phase16-evidence-v1.json';
export const PHASE16_NOW = '2027-01-01T00:00:00.000Z';
export const PHASE16_MAX_BYTES = 1048576;

const EXPECTED_PHASE16_GO_TESTS = [
    'TestPhase16BrokerAuditLimits',
    'TestPhase16DeterministicBrokerSummary',
    'TestPhase16FixtureManifestAgreement',
];
const EXISTING_PHASE46_GO_TESTS = [
    'TestPhase46HTTPAuthWorkerBindingProfileAllowlistAndStrictVersion',
    'TestPhase46HTTPConcurrentDuplicateResultCountedOnce',
    'TestPhase46HTTPInfraErrorBecomesSENeverLearnerVerdictAndPublicClean',
    'TestPhase46HTTPLeaseExpiryRequeueBumpsGenerationAndRejectsOldWorker',
    'TestPhase46HTTPLifecycleHappyPathAndJobV1RoundTrip',
    'TestPhase46HTTPTwoPhaseCancelRejectsLateResultAndHeartbeatSignalsCancel',
    'TestPhase46PublicDTORejectsWorkerOnlyFields',
    'TestPhase46WorkerStateTransitionTable',
];

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

function readLf(absPath) {
    return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
}

function childEnv(extra = {}) {
    const env = { ...process.env, ...extra };
    delete env.NODE_TEST_CONTEXT;
    env.PYTHONDONTWRITEBYTECODE = '1';
    return env;
}

function runCmd(cmd, args, cwd, timeoutMs, extraEnv = {}) {
    const r = spawnSync(cmd, args, {
        cwd,
        env: childEnv(extraEnv),
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) {
        throw new Error(`${cmd} ${args.join(' ')} failed to run: ${r.error.message}\n${r.stderr || ''}`);
    }
    return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function goModulePath(goModText) {
    const match = /^module\s+(\S+)\s*$/m.exec(goModText);
    if (!match) throw new Error('go.mod module path missing');
    return match[1];
}

function parseGoTestJson(stdout, modulePath) {
    const packagePassed = new Set();
    const packageFailed = new Set();
    const topPassed = [];
    const topFailed = [];
    const topSkipped = [];
    for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        let ev;
        try {
            ev = JSON.parse(trimmed);
        } catch {
            continue;
        }
        if (!ev.Test) {
            if (ev.Package && ev.Action === 'pass') packagePassed.add(ev.Package);
            if (ev.Package && ev.Action === 'fail') packageFailed.add(ev.Package);
            continue;
        }
        if (ev.Test.includes('/')) continue;
        if (ev.Action === 'pass') topPassed.push(ev.Test);
        else if (ev.Action === 'fail') topFailed.push(ev.Test);
        else if (ev.Action === 'skip') topSkipped.push(ev.Test);
    }
    const workerprotoPkg = `${modulePath}/internal/workerproto`;
    const auditWorkerprotoPkg = `${modulePath}/internal/audit/workerproto`;
    const contractPkg = `${modulePath}/internal/contract`;
    const workerprotoPackagePassed =
        packagePassed.has(workerprotoPkg) && !packageFailed.has(workerprotoPkg) &&
        packagePassed.has(auditWorkerprotoPkg) && !packageFailed.has(auditWorkerprotoPkg);
    const contractPackagePassed = packagePassed.has(contractPkg) && !packageFailed.has(contractPkg);
    return {
        workerprotoPackagePassed,
        contractPackagePassed,
        topPassed,
        topFailed: topFailed.sort(),
        topSkipped: topSkipped.sort(),
    };
}

export async function runAudit({ rootDir = ROOT } = {}) {
    const root = resolve(rootDir);
    const fixturesDir = join(root, 'packages', 'contracts', 'fixtures', 'judging');
    const manifestPath = join(fixturesDir, 'manifest.json');
    if (!existsSync(manifestPath)) throw new Error(`missing manifest fixture: ${manifestPath}`);
    const manifest = JSON.parse(readLf(manifestPath));
    const cases = manifest.cases.map((entry) => ({
        caseId: entry.file,
        kind: entry.envelope === 'ResultEnvelopeV1' ? 'result' : 'job',
        raw: readLf(join(fixturesDir, entry.file)),
    }));
    const validFixtureCount = manifest.cases.filter((c) => c.expectValid).length;
    const invalidFixtureCount = manifest.cases.length - validFixtureCount;

    // 1. Node job-v1 reference codec (tracked pure JS reference used by TC-46).
    const referencePath = join(root, 'tests', 'contracts', 'job-v1-reference.mjs');
    if (!existsSync(referencePath)) throw new Error(`missing Node job-v1 reference codec: ${referencePath}`);
    const reference = await import(pathToFileURL(referencePath).href);
    const nodeDecisions = reference.evaluateCases(cases, { now: PHASE16_NOW, maxBytes: PHASE16_MAX_BYTES });
    const nodeByFile = new Map(nodeDecisions.map((d) => [d.caseId, { accepted: d.accepted, code: d.code }]));

    // Node packages/contracts/index.cjs: no job-v1 envelope validator export; cross-check enums only.
    const requireFromHere = createRequire(import.meta.url);
    const contractsIndex = requireFromHere(join(root, 'packages', 'contracts', 'index.cjs'));
    const schema = JSON.parse(readLf(join(root, 'packages', 'contracts', 'judging', 'job-v1.schema.json')));
    const indexExportNames = Object.keys(contractsIndex).sort();
    const sameSorted = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    const schemaRuntimeEnum = schema.$defs.runtime.enum;
    const schemaVerdictEnum = schema.$defs.verdict.enum;
    const schemaModeEnum = schema.$defs.mode.enum;
    const schemaPurposeEnum = schema.$defs.purpose.enum;
    const modeRuntimeValues = Object.values(contractsIndex.MODE_RUNTIMES).flat();
    const nodeIndexCrossCheck = {
        module: 'packages/contracts/index.cjs',
        exportNamesSorted: indexExportNames,
        directJobEnvelopeValidatorExportPresent: indexExportNames.some((name) => /job/i.test(name)),
        contractVersion: contractsIndex.CONTRACT_VERSION,
        runtimeEnumMatchesSchema: sameSorted(contractsIndex.RUNTIMES, schemaRuntimeEnum),
        verdictEnumMatchesSchema: sameSorted(contractsIndex.VERDICTS, schemaVerdictEnum),
        modeEnumMatchesSchema: sameSorted(contractsIndex.EXECUTION_MODES, schemaModeEnum),
        purposeEnumMatchesSchema: sameSorted(contractsIndex.PURPOSES, schemaPurposeEnum),
        indexPurposesSorted: [...contractsIndex.PURPOSES].sort(),
        schemaPurposesSorted: [...schemaPurposeEnum].sort(),
        nodeInternalOnlyValidatePurposePresent: contractsIndex.PURPOSES.includes('validate') && !schemaPurposeEnum.includes('validate'),
        modeRuntimeMapKeysMatchSchemaModeEnum: sameSorted(Object.keys(contractsIndex.MODE_RUNTIMES), schemaModeEnum),
        allModeRuntimeValuesInSchemaRuntimeEnum: modeRuntimeValues.every((rt) => schemaRuntimeEnum.includes(rt)),
    };

    // 2. Python codec subprocess (-B -S, stdlib only, PYTHONDONTWRITEBYTECODE=1).
    const pyTmp = mkdtempSync(join(os.tmpdir(), 'codenavi-p16-py-'));
    let pythonDecisions;
    try {
        const casesPath = join(pyTmp, 'cases.json');
        writeFileSync(casesPath, JSON.stringify(cases), 'utf8');
        const pyBin = process.env.PYTHON || 'python';
        const py = runCmd(
            pyBin,
            [
                '-B',
                '-S',
                join(root, 'workers', 'go-runner', 'tools', 'python_codec.py'),
                '--now',
                PHASE16_NOW,
                '--max-bytes',
                String(PHASE16_MAX_BYTES),
                casesPath,
            ],
            root,
            60000,
        );
        if (py.status !== 0) throw new Error(`python_codec failed (exit ${py.status}): ${py.stderr.slice(0, 600)}`);
        pythonDecisions = JSON.parse(py.stdout);
    } finally {
        rmSync(pyTmp, { recursive: true, force: true, maxRetries: 3 });
    }
    const pythonByFile = new Map(pythonDecisions.map((d) => [d.caseId, { accepted: d.accepted, code: d.code }]));

    // 3. Go: go vet + single go test -race run; Go test writes deterministic broker summary.
    const goDir = join(root, 'workers', 'go-runner');
    const goBin = process.env.CODENAVI_GO_BIN || 'go';
    const modulePath = goModulePath(readLf(join(goDir, 'go.mod')));
    const goTmp = mkdtempSync(join(os.tmpdir(), 'codenavi-p16-go-'));
    let goAudit;
    let goTestInfo;
    let vet;
    let test;
    try {
        const summaryOut = join(goTmp, 'go-summary.json');
        const vetArgs = ['vet', '-tags=audit', './internal/audit/workerproto/...', './internal/workerproto/...', './internal/contract/...'];
        const testArgs = ['test', '-tags=audit', '-race', '-count=1', '-json', './internal/audit/workerproto/...', './internal/workerproto/...', './internal/contract/...'];
        vet = runCmd(goBin, vetArgs, goDir, 60000);
        if (vet.status !== 0) throw new Error(`go vet failed (exit ${vet.status}): ${vet.stderr.slice(0, 800)}`);
        test = runCmd(
            goBin,
            testArgs,
            goDir,
            110000,
            { CODENAVI_P16_SUMMARY_OUT: summaryOut },
        );
        if (!existsSync(summaryOut)) {
            throw new Error(`go test did not write CODENAVI_P16_SUMMARY_OUT (exit ${test.status}): ${test.stderr.slice(0, 800)}`);
        }
        goAudit = JSON.parse(readLf(summaryOut));
        const parsed = parseGoTestJson(test.stdout, modulePath);
        const phase16Names = parsed.topPassed.filter((name) => name.startsWith('TestPhase16')).sort();
        const existingPhase46Present = EXISTING_PHASE46_GO_TESTS.every((name) => parsed.topPassed.includes(name));
        goTestInfo = {
            goVetCommand: ['go', ...vetArgs],
            goTestRaceCommand: ['go', ...testArgs],
            goVetExitCode: vet.status,
            goTestRaceExitCode: test.status,
            raceDetectorEnabled: true,
            workerprotoPackagePassed: parsed.workerprotoPackagePassed,
            contractPackagePassed: parsed.contractPackagePassed,
            topLevelTestsFailedCount: parsed.topFailed.length,
            topLevelTestsSkippedCount: parsed.topSkipped.length,
            phase16TopLevelTestNamesSorted: phase16Names,
            phase16TopLevelTestCount: phase16Names.length,
            existingPhase46TopLevelTestsPresent: existingPhase46Present,
        };
        const phase16TestsOk = JSON.stringify(phase16Names) === JSON.stringify(EXPECTED_PHASE16_GO_TESTS);
        if (
            test.status !== 0 ||
            !goTestInfo.workerprotoPackagePassed ||
            !goTestInfo.contractPackagePassed ||
            goTestInfo.topLevelTestsFailedCount !== 0 ||
            goTestInfo.topLevelTestsSkippedCount !== 0 ||
            !phase16TestsOk ||
            !existingPhase46Present
        ) {
            throw new Error(
                `go test -race failed contract: ${JSON.stringify({
                    status: test.status,
                    workerprotoPackagePassed: goTestInfo.workerprotoPackagePassed,
                    contractPackagePassed: goTestInfo.contractPackagePassed,
                    failed: parsed.topFailed,
                    skipped: parsed.topSkipped,
                    phase16Names,
                    existingPhase46Present,
                })}\n${test.stderr.slice(0, 800)}`,
            );
        }
    } finally {
        rmSync(goTmp, { recursive: true, force: true, maxRetries: 3 });
    }

    // 4. Cross-codec matrix over the same manifest fixtures.
    const goByFile = new Map((goAudit.fixtureDecisions || []).map((d) => [d.file, { accepted: d.accepted, code: d.code }]));
    if (goByFile.size !== manifest.cases.length) {
        throw new Error(`Go fixture decision count ${goByFile.size} != manifest cases ${manifest.cases.length}`);
    }
    const matrix = manifest.cases.map((entry) => {
        const node = nodeByFile.get(entry.file);
        const go = goByFile.get(entry.file);
        const python = pythonByFile.get(entry.file);
        if (!node || !go || !python) throw new Error(`missing codec decision for fixture ${entry.file}`);
        const allThreeAgree =
            node.accepted === go.accepted &&
            go.accepted === python.accepted &&
            node.code === go.code &&
            go.code === python.code;
        const matchesManifestValidity =
            node.accepted === entry.expectValid &&
            go.accepted === entry.expectValid &&
            python.accepted === entry.expectValid;
        return {
            file: entry.file,
            envelope: entry.envelope,
            expectValid: entry.expectValid,
            node: { accepted: node.accepted, code: node.code },
            go: { accepted: go.accepted, code: go.code },
            python: { accepted: python.accepted, code: python.code },
            allThreeAgree,
            matchesManifestValidity,
        };
    });
    const agreeCount = matrix.filter((row) => row.allThreeAgree).length;
    const matchCount = matrix.filter((row) => row.matchesManifestValidity).length;
    const distinctCodesSorted = [...new Set(matrix.flatMap((row) => [row.node.code, row.go.code, row.python.code]))].sort();
    if (agreeCount !== matrix.length || matchCount !== matrix.length) {
        const disagree = matrix.filter((row) => !row.allThreeAgree || !row.matchesManifestValidity);
        throw new Error(`three-codec fixture disagreement: ${JSON.stringify(disagree)}`);
    }

    const doc = {
        schemaVersion: 1,
        evidenceClass: 'phase16-independent-http-job-broker-limits-and-job-v1-three-codec-fixture-agreement',
        contractAnchors: {
            phase09JobSchema: 'packages/contracts/judging/job-v1.schema.json',
            phase09SchemaVersion: 'job-v1',
            phase09FixturesManifest: 'packages/contracts/fixtures/judging/manifest.json',
            phase09FrozenFixtureCount: manifest.cases.length,
            milestone04LifecycleProtocol: 'worker-lifecycle-v1',
            milestone04IsolationProfiles: 'packages/contracts/judging/isolation-profiles-v1.json',
            independentBroker: 'workers/go-runner/internal/workerproto/server.go (in-memory trial HTTP job broker on 127.0.0.1:0)',
            brokerAuditSource: 'workers/go-runner/internal/audit/workerproto/broker_audit.go',
            springReal: false,
        },
        goTest: goTestInfo,
        goBrokerAudit: goAudit,
        crossCodec: {
            now: PHASE16_NOW,
            maxBytes: PHASE16_MAX_BYTES,
            fixtureCount: manifest.cases.length,
            validFixtureCount,
            invalidFixtureCount,
            allThreeCodecsAgreeCount: agreeCount,
            matchesManifestValidityCount: matchCount,
            allThreeAgreeOnAllFixtures: agreeCount === manifest.cases.length,
            allMatchManifestValidity: matchCount === manifest.cases.length,
            distinctCodesSorted,
            codecModules: {
                nodeReference: 'tests/contracts/job-v1-reference.mjs',
                goContract: 'workers/go-runner/internal/contract/contract.go',
                python: 'workers/go-runner/tools/python_codec.py',
            },
            pythonInvocation: {
                executable: 'python',
                flags: ['-B', '-S'],
                bytecodeDisabled: true,
            },
            nodeIndexCrossCheck,
            matrix,
        },
        boundaries: {
            springLive: 'NOT_RUN',
            externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
            g6Certification: 'NOT_RUN',
            githubActionsCi: 'NOT_RUN_CI',
            humanStudy: 'NOT_RUN_HUMAN_STUDY',
            brokerPersistence: 'in-memory Go trial coordinator (server.go), not PostgreSQL production queue',
            forbiddenPort8888Used: false,
            untrackedAppsServerTouched: false,
        },
    };
    return doc;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? resolve(process.argv[outIdx + 1]) : ROOT;
    const doc = await runAudit({ rootDir: ROOT });
    const target = join(outDir, EVIDENCE_REL);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, canonicalJson(doc), 'utf8');
    console.log('JOB_BROKER_PHASE16_WRITTEN', target);
    console.log(
        JSON.stringify(
            {
                goVetExitCode: doc.goTest.goVetExitCode,
                goTestRaceExitCode: doc.goTest.goTestRaceExitCode,
                phase16TopLevelTestCount: doc.goTest.phase16TopLevelTestCount,
                limitSummary: doc.goBrokerAudit.limitSummary,
                fixtureCount: doc.crossCodec.fixtureCount,
                allThreeCodecsAgreeCount: doc.crossCodec.allThreeCodecsAgreeCount,
                matchesManifestValidityCount: doc.crossCodec.matchesManifestValidityCount,
            },
            null,
            2,
        ),
    );
}
