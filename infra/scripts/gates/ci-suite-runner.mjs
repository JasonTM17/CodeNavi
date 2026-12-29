#!/usr/bin/env node
// Phase 95 / TC-95 suite runner: executes catalog suites, writes tamper-evident
// TAP/spec/JUnit/Python/Go parsed evidence records and builds the manifest that
// infra/scripts/gates/ci-evidence-gate.mjs evaluates.
// The runner exits 0 once evidence collection completes (even if a child suite
// failed — the gate makes the pass/fail verdict); it exits 2 only on runner I/O
// or usage errors. Missing diff/base information fails SAFE toward running MORE
// suites, never fewer.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeFixtureParity, parseTapSummary, verifyFixtureParityLock } from './ci-evidence-gate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DEFAULT_CATALOG_DOC = join(ROOT, 'docs/ci-evidence-matrix.md');
const ZERO_SHA = /^0{40}$/;

export function extractCatalog(docText) {
    for (const m of String(docText).matchAll(/```json\s*\n([\s\S]*?)```/g)) {
        try {
            const parsed = JSON.parse(m[1]);
            if (parsed && parsed.policyVersion !== undefined && Array.isArray(parsed.suites)) return parsed;
        } catch {
            // Non-catalog fenced JSON blocks are skipped.
        }
    }
    throw new Error('No canonical ci-suite catalog block found');
}

export function globToRegExp(pattern) {
    const norm = String(pattern).replace(/\\/g, '/');
    let out = '';
    let i = 0;
    while (i < norm.length) {
        if (norm.startsWith('/**/', i)) {
            out += '/(?:[^/]+/)*';
            i += 4;
            continue;
        }
        if (norm.startsWith('/**', i) && i + 3 === norm.length) {
            out += '(?:/.*)?';
            i += 3;
            continue;
        }
        if (norm.startsWith('**/', i)) {
            out += '(?:[^/]+/)*';
            i += 3;
            continue;
        }
        if (norm.startsWith('**', i)) {
            out += '.*';
            i += 2;
            continue;
        }
        const ch = norm[i];
        if ('\\^$.|?+()[]{}'.includes(ch)) {
            out += `\\${ch}`;
            i += 1;
            continue;
        }
        if (ch === '*') {
            out += '[^/]*';
            i += 1;
            continue;
        }
        if (ch === '?') {
            out += '[^/]';
            i += 1;
            continue;
        }
        out += ch;
        i += 1;
    }
    return new RegExp(`^${out}$`);
}

export function matchesAnyPattern(filePath, patterns) {
    const norm = String(filePath).replace(/\\/g, '/').replace(/^\.\//, '');
    return (patterns ?? []).some((p) => globToRegExp(p).test(norm));
}

export function parsePythonUnittestCounts(text) {
    const clean = String(text ?? '');
    const ranMatches = [...clean.matchAll(/Ran (\d+) tests? in [\d.]+s/g)];
    if (!ranMatches.length) return null;
    const tests = Number(ranMatches[ranMatches.length - 1][1]);
    const tail = clean.slice(ranMatches[ranMatches.length - 1].index);
    let fail = 0;
    let skipped = 0;
    let ok = false;
    const failedMatch = /FAILED \(([^)]*)\)/.exec(tail);
    if (failedMatch) {
        for (const part of failedMatch[1].split(',')) {
            const [k, v] = part.trim().split('=').map((s) => s.trim());
            const n = Number(v) || 0;
            if (k === 'failures' || k === 'errors') fail += n;
            if (k === 'skipped') skipped += n;
        }
    } else if (/\bOK\b/.test(tail)) {
        ok = true;
        const skipMatch = /OK \(skipped=(\d+)\)/.exec(tail);
        if (skipMatch) skipped = Number(skipMatch[1]);
    }
    return { tests, pass: Math.max(0, tests - fail - skipped), fail, skipped: skipped || (ok ? skipped : 0), todo: 0 };
}

export function parseGoTestCounts(text) {
    const clean = String(text ?? '');
    const pass = (clean.match(/^\s*--- PASS:/gm) ?? []).length;
    const fail = (clean.match(/^\s*--- FAIL:/gm) ?? []).length;
    const skipped = (clean.match(/^\s*--- SKIP:/gm) ?? []).length;
    const okPkgs = (clean.match(/^ok\s+\S+/gm) ?? []).length;
    if (pass === 0 && fail === 0 && skipped === 0 && okPkgs === 0) return null;
    return { tests: pass + fail + skipped, pass, fail, skipped, todo: 0 };
}

export function parseJUnitCounts(text) {
    const clean = String(text ?? '');
    if (!/<testsuite\b/.test(clean)) return null;
    const cases = (clean.match(/<testcase\b/g) ?? []).length;
    const fail = (clean.match(/<(?:failure|error)\b/g) ?? []).length;
    const skippedTags = (clean.match(/<skipped\b/g) ?? []).length;
    return { tests: cases, pass: Math.max(0, cases - fail - skippedTags), fail, skipped: skippedTags, todo: 0 };
}

export function parseRunnerCounts(text) {
    const tap = parseTapSummary(text);
    if (tap.tests !== null) {
        return {
            tests: tap.tests,
            pass: tap.pass ?? 0,
            fail: tap.fail ?? 0,
            skipped: tap.skipped ?? 0,
            todo: tap.todo ?? 0,
        };
    }
    return parseJUnitCounts(text) ?? parsePythonUnittestCounts(text) ?? parseGoTestCounts(text)
        ?? { tests: null, pass: null, fail: null, skipped: null, todo: null };
}

export function isSuiteTriggered(suite, changedFiles) {
    if (!Array.isArray(changedFiles)) return true;
    const patterns = Array.isArray(suite.pathPatterns) && suite.pathPatterns.length ? suite.pathPatterns : ['**'];
    return changedFiles.some((f) => matchesAnyPattern(f, patterns));
}

function parseArgs(argv) {
    const out = { runSuites: [] };
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith('--')) continue;
        const key = token.slice(2);
        const next = argv[i + 1];
        if (key === 'no-diff-guard' || key === 'help') {
            out[key] = true;
        } else if (key === 'run-suite') {
            out.runSuites.push(next);
            i += 1;
        } else {
            out[key] = next;
            i += 1;
        }
    }
    return out;
}

function gitText(args, cwd = ROOT) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 });
    return r.status === 0 ? String(r.stdout).trim() : null;
}

// Returns an array of changed file paths, or null when the diff cannot be computed.
export function resolveChangedFiles({ changedFilesPath, baseSha, headSha, cwd = ROOT } = {}) {
    if (changedFilesPath) {
        return readFileSync(changedFilesPath, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
    if (!baseSha || !headSha || ZERO_SHA.test(baseSha) || ZERO_SHA.test(headSha)) return null;
    const baseOk = spawnSync('git', ['cat-file', '-e', `${baseSha}^{commit}`], { cwd, stdio: 'ignore' }).status === 0;
    if (!baseOk) return null;
    const r = spawnSync('git', ['diff', '--name-only', `${baseSha}...${headSha}`], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) return null;
    return String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export function sha256Hex(text) {
    return createHash('sha256').update(text).digest('hex');
}

function cleanChildEnv(extraEnv = {}) {
    const env = { ...process.env, FORCE_COLOR: '0', ...extraEnv };
    delete env.NODE_TEST_CONTEXT;
    if (!env.MONGOMS_VERSION) env.MONGOMS_VERSION = '7.0.24';
    return env;
}

export function runSuiteCommand(suite, { cwd = ROOT, sha, extraEnv = {}, spawnImpl = spawnSync, fixtureParity = computeFixtureParity(ROOT) } = {}) {
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/i.test(sha)) {
        throw new Error(`runSuiteCommand requires a 40-hex commit sha, got ${String(sha)}`);
    }
    const startedAt = new Date();
    const commands = suite.commands ?? (suite.npmScript ? [`npm run ${suite.npmScript}`] : []);
    if (!commands.length) throw new Error(`Suite ${suite.id} has no commands`);
    const commandDir = suite.commandDir ? resolve(cwd, suite.commandDir) : cwd;
    const dirExists = existsSync(commandDir);
    // JUnit XML mode (e.g. Gradle): wipe stale TEST-*.xml before running so a failed
    // build or filtered-out test class can never inherit counts from an earlier run.
    // junitXmlDirs aggregates multi-module Gradle test results (Spring server).
    const junitXmlRelDirs = [];
    if (typeof suite.junitXmlDir === 'string' && suite.junitXmlDir.trim()) junitXmlRelDirs.push(suite.junitXmlDir.trim());
    if (Array.isArray(suite.junitXmlDirs)) {
        for (const relDir of suite.junitXmlDirs) {
            if (typeof relDir === 'string' && relDir.trim() && !junitXmlRelDirs.includes(relDir.trim())) junitXmlRelDirs.push(relDir.trim());
        }
    }
    const junitXmlDirs = junitXmlRelDirs.map((relDir) => resolve(commandDir, relDir));
    for (const junitXmlDir of junitXmlDirs) {
        if (existsSync(junitXmlDir)) {
            for (const entry of readdirSync(junitXmlDir)) {
                if (/^TEST-.*\.xml$/i.test(entry)) rmSync(join(junitXmlDir, entry), { force: true });
            }
        }
    }
    const chunks = [];
    let exitCode = 0;
    if (!dirExists) {
        exitCode = 1;
        chunks.push(`commandDir does not exist: ${suite.commandDir}\n`);
    } else {
        for (const rawCmd of commands) {
            const cmd = process.platform === 'win32' ? rawCmd.replace(/^\.\/gradlew(?=\s|$)/, 'gradlew.bat') : rawCmd;
            const r = spawnImpl(cmd, {
                cwd: commandDir,
                shell: true,
                env: cleanChildEnv({ ...(suite.env ?? {}), ...extraEnv }),
                encoding: 'utf8',
                maxBuffer: 64 * 1024 * 1024,
                timeout: Number(suite.timeoutMs ?? 20 * 60 * 1000),
            });
            chunks.push(`$ ${cmd}\n${r.stdout ?? ''}\n${r.stderr ?? ''}\n`);
            const code = typeof r.status === 'number' ? r.status : 1;
            if (code !== 0) {
                exitCode = code;
                break;
            }
        }
    }
    const finishedAt = new Date();
    let body = chunks.join('\n');
    let counts = parseRunnerCounts(body);
    if (junitXmlDirs.length) {
        const xmlTotals = { tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0 };
        let xmlFileCount = 0;
        for (const junitXmlDir of junitXmlDirs) {
            const xmlFiles = existsSync(junitXmlDir)
                ? readdirSync(junitXmlDir).filter((name) => /^TEST-.*\.xml$/i.test(name)).sort()
                : [];
            for (const name of xmlFiles) {
                const parsed = parseJUnitCounts(readFileSync(join(junitXmlDir, name), 'utf8'));
                if (parsed) {
                    xmlFileCount += 1;
                    xmlTotals.tests += parsed.tests;
                    xmlTotals.pass += parsed.pass;
                    xmlTotals.fail += parsed.fail;
                    xmlTotals.skipped += parsed.skipped;
                }
            }
        }
        body += `\n# junitXmlFiles=${xmlFileCount} tests=${xmlTotals.tests} fail=${xmlTotals.fail} skipped=${xmlTotals.skipped}\n`;
        counts = xmlTotals;
    }
    const header = [
        `# suite: ${suite.id}`,
        `# sha: ${sha}`,
        `# exitCode: ${exitCode}`,
        `# startedAt: ${startedAt.toISOString()}`,
        '',
    ].join('\n');
    const log = `${header}${body}`;
    return {
        startedAt: startedAt.toISOString(),
        log,
        record: {
            suiteId: suite.id,
            sha,
            exitCode,
            tests: counts.tests,
            pass: counts.pass,
            fail: counts.fail,
            skipped: counts.skipped,
            todo: counts.todo,
            startedAt: startedAt.toISOString(),
            finishedAt: finishedAt.toISOString(),
            logFile: `${suite.id}.log`,
            logSha256: sha256Hex(log),
            runtimeFingerprint: `node=${process.version};platform=${process.platform};arch=${process.arch}`,
            contractVersion: fixtureParity.contractVersion,
            fixtureDigest: fixtureParity.combinedSha256,
            policyVersion: 1,
        },
    };
}

export function writeManifest(manifestOut, { sha, suites, policy }) {
    mkdirSync(dirname(manifestOut), { recursive: true });
    const existing = existsSync(manifestOut) ? JSON.parse(readFileSync(manifestOut, 'utf8')) : null;
    const commitTimestampMs = existing?.sha === sha ? existing.commitTimestampMs : undefined;
    let resolvedCommitMs = commitTimestampMs;
    let commitTimestampIso;
    if (resolvedCommitMs === undefined) {
        const raw = gitText(['show', '-s', '--format=%cI', sha]);
        if (raw) {
            const ms = Date.parse(raw);
            if (Number.isFinite(ms)) {
                resolvedCommitMs = ms;
                commitTimestampIso = new Date(ms).toISOString();
            }
        }
    }
    if (process.env.CN_CI_COMMIT_TIMESTAMP_MS) {
        resolvedCommitMs = Number(process.env.CN_CI_COMMIT_TIMESTAMP_MS);
        commitTimestampIso = new Date(resolvedCommitMs).toISOString();
    }
    const byId = new Map((existing?.sha === sha && Array.isArray(existing.suites) ? existing.suites : []).map((s) => [s.id, s]));
    for (const s of suites) byId.set(s.id, s);
    const manifest = {
        sha,
        ...(commitTimestampIso ? { commitTimestamp: commitTimestampIso } : {}),
        ...(Number.isFinite(resolvedCommitMs) ? { commitTimestampMs: resolvedCommitMs } : {}),
        suites: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)),
        policy: { maxAgeMs: 3_600_000, allowSkipped: false, ...(policy ?? {}) },
    };
    writeFileSync(manifestOut, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    return manifest;
}

export function runCli(argv = process.argv.slice(2)) {
    const args = parseArgs(argv);
    if (args.help) {
        console.log('Usage: node infra/scripts/gates/ci-suite-runner.mjs (--run-suite <id> | --batch-suites a,b) --manifest-out <file> --evidence-dir <dir> --sha <sha> [--base-sha <sha> --head-sha <sha> | --changed-files <file>] [--no-diff-guard] [--catalog-doc <md> | --catalog-json <json>]');
        return 0;
    }
    try {
        const manifestOut = args['manifest-out'];
        const evidenceDir = args['evidence-dir'];
        const sha = args.sha || process.env.GITHUB_SHA || gitText(['rev-parse', 'HEAD']);
        if (!manifestOut || !evidenceDir || !sha) throw new Error('manifest-out, evidence-dir and sha are required');
        let catalog;
        if (args['catalog-json']) catalog = JSON.parse(readFileSync(resolve(args['catalog-json']), 'utf8'));
        else catalog = extractCatalog(readFileSync(resolve(args['catalog-doc'] || DEFAULT_CATALOG_DOC), 'utf8'));
        const suitesById = new Map(catalog.suites.map((s) => [s.id, s]));
        const fixtureParityCheck = verifyFixtureParityLock(ROOT);
        if (!fixtureParityCheck.ok) {
            throw new Error(`fixture parity lock check failed: ${fixtureParityCheck.errors.join('; ')}`);
        }
        const fixtureParity = fixtureParityCheck.computed;

        const requestedIds = [
            ...args.runSuites,
            ...(args['batch-suites'] ? args['batch-suites'].split(',').map((s) => s.trim()).filter(Boolean) : []),
        ];
        if (!requestedIds.length) throw new Error('At least one --run-suite or --batch-suites is required');
        for (const id of requestedIds) if (!suitesById.has(id)) throw new Error(`Unknown suite id: ${id}`);

        const changedFiles = args['no-diff-guard']
            ? null
            : resolveChangedFiles({
                changedFilesPath: args['changed-files'] ? resolve(args['changed-files']) : undefined,
                baseSha: args['base-sha'],
                headSha: args['head-sha'] || sha,
            });
        if (changedFiles === null && !args['no-diff-guard']) {
            console.log('diff-guard: base diff unavailable -> fail-safe running ALL requested candidate suites');
        }

        mkdirSync(resolve(evidenceDir), { recursive: true });
        // Register triggered suites into the manifest BEFORE spawning child commands so a
        // mid-suite runner failure cannot silently drop an expected suite from the manifest.
        const triggered = requestedIds
            .map((id) => suitesById.get(id))
            .filter((suite) => isSuiteTriggered(suite, changedFiles));

        writeManifest(resolve(manifestOut), {
            sha,
            suites: triggered,
            policy: {
                fixtureDigest: fixtureParity.combinedSha256,
                contractVersion: fixtureParity.contractVersion,
                requireFixtureParity: true,
                ...(Array.isArray(catalog.allowedSkips) ? { allowedSkips: catalog.allowedSkips } : {}),
            },
        });

        for (const suite of requestedIds.map((id) => suitesById.get(id))) {
            if (!triggered.includes(suite)) {
                console.log(`SKIP-BY-PATH-FILTER ${suite.id} (not triggered by changed files; excluded from expectedSuites)`);
                continue;
            }
            console.log(`RUN suite=${suite.id} sha=${sha}`);
            const result = runSuiteCommand(suite, { cwd: ROOT, sha, fixtureParity });
            writeFileSync(join(resolve(evidenceDir), `${suite.id}.log`), result.log, 'utf8');
            writeFileSync(join(resolve(evidenceDir), `${suite.id}.json`), JSON.stringify(result.record, null, 2) + '\n', 'utf8');
            console.log(`DONE suite=${suite.id} exitCode=${result.record.exitCode} tests=${result.record.tests} fail=${result.record.fail}`);
        }
        // Evidence collection completed; ci-evidence-gate.mjs makes the release verdict.
        return 0;
    } catch (error) {
        console.error(`ci-suite-runner internal error: ${error.message}`);
        return 2;
    }
}

function invokedDirectly() {
    if (!process.argv[1]) return false;
    const modulePath = fileURLToPath(import.meta.url);
    const entryPath = resolve(process.argv[1]);
    return process.platform === 'win32'
        ? modulePath.toLowerCase() === entryPath.toLowerCase()
        : modulePath === entryPath;
}

if (invokedDirectly()) {
    process.exitCode = runCli(process.argv.slice(2));
}
