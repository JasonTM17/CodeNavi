/**
 * Phase 08 R1 release-candidate dossier contract.
 *
 * Every fixture here is synthesised in an isolated temporary repository: tiny
 * catalogs, a synthetic lockfile and synthetic approver names. Nothing touches
 * the real checkout, real `.env*`, real content or a real registry, and no git
 * command that writes history is issued against the project repository.
 *
 * The suite proves: a dirty tree is never releasable (even under a hostile git
 * environment); a clean fixture produces a structurally valid and deterministic
 * dossier; a PASS is accepted only with a verified evidence hash; stale
 * approvals, unsafe evidence paths and unverifiable hashes are refused; secret
 * canaries are never emitted; the generator does not mutate the repository.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../../infra/release/candidate-dossier.mjs');
const TEMP_ROOT = resolve(tmpdir(), 'opencode');
const SECRET_CANARY = 'CANARY-dossier-never-emit-4f7c2a';
const ENV_CANARY = 'CANARY-dossier-env-never-emit-91bd';
const GATE_RUN_AT = '2026-12-27T10:00:00.000Z';
const APPROVAL_TIME = '2026-12-27T12:00:00.000Z';
const TRUST_MODEL = 'operator-attested-inputs; hashes verified, truth not independent';

const CATALOGS = {
    // Derived on purpose: counts must come from the fixture catalogs, never from
    // a hardcoded "99/128" in the generator.
    algorithms: { count: 3, prefix: 100 },
    sql: { count: 2, prefix: 200 },
    'system-design': { count: 1, prefix: 300 },
    'design-patterns': { count: 1, prefix: 400 },
};
const EXPECTED_PROBLEMS = 3 + 2 + 1 + 1;
const EXPECTED_ALGORITHM_PAIRS = 3 * 4;
const DIGEST = `sha256:${'ab'.repeat(32)}`;
const GATE_IDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'];

mkdirSync(TEMP_ROOT, { recursive: true });

function sha256(text) {
    return createHash('sha256').update(text).digest('hex');
}

function catalogDocument({ count, prefix }) {
    return {
        contractVersion: 1,
        count,
        problems: Array.from({ length: count }, (_, index) => ({ problemId: prefix + index })),
    };
}

async function writeCatalogs(repo) {
    for (const [pillar, shape] of Object.entries(CATALOGS)) {
        const dir = join(repo, 'content/problems', pillar);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'catalog.json'), `${JSON.stringify(catalogDocument(shape), null, 2)}\n`, 'utf8');
    }
}

function git(repo, args) {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
    return result.stdout;
}

async function makeRepo({ dirtyEntries = 0 } = {}) {
    const repo = await mkdtemp(join(TEMP_ROOT, 'candidate-dossier-'));
    git(repo, ['init', '-q']);
    await writeCatalogs(repo);
    await writeFile(join(repo, 'package-lock.json'), `${JSON.stringify({
        name: 'candidate-dossier-fixture',
        lockfileVersion: 3,
        packages: { '': { name: 'candidate-dossier-fixture' } },
        note: SECRET_CANARY,
    }, null, 2)}\n`, 'utf8');
    await writeFile(join(repo, 'README.md'), 'fixture\n', 'utf8');
    // Local identity only (never global). It matches the project owner because the
    // machine-wide commit hook on the owner's host accepts no other author; CI has
    // no such hook but still needs *some* author configured.
    git(repo, ['config', 'user.name', 'Nguyen Tien Son']);
    git(repo, ['config', 'user.email', 'jasonbmt06@gmail.com']);
    git(repo, ['config', 'commit.gpgsign', 'false']);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'chore: fixture baseline']);
    for (let index = 0; index < dirtyEntries; index += 1) {
        await writeFile(join(repo, `dirty-${index}.txt`), `${SECRET_CANARY}\n`, 'utf8');
    }
    return repo;
}

function runDossier(repo, extraArgs = [], extraEnv = {}) {
    return spawnSync(process.execPath, [SCRIPT, '--repo', repo, ...extraArgs], {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, CODENAVI_SESSION_SECRET: ENV_CANARY, ...extraEnv },
    });
}

function parseRun(result) {
    assert.equal(result.status, 0, `dossier exited ${result.status}: ${result.stderr}`);
    return JSON.parse(result.stdout);
}

/**
 * Evidence lives beside the fixture repo, never inside it: the repo must stay
 * clean. Each gate gets a real file whose sha256 is declared and verifiable.
 */
async function writeEvidenceSet(repo, { gateOverrides = {} } = {}) {
    const dir = join(TEMP_ROOT, `${basename(repo)}-evidence`);
    await mkdir(join(dir, 'gates'), { recursive: true });
    const gates = {};
    for (const id of GATE_IDS) {
        const body = `gate ${id} fixture evidence\n`;
        const relative = `gates/${id}.log`;
        await writeFile(join(dir, relative), body, 'utf8');
        gates[id] = {
            status: 'PASS',
            runAt: GATE_RUN_AT,
            command: `run-${id}`,
            environment: 'isolated staging / ubuntu-24.04 / Node 24',
            evidence: relative,
            evidenceSha256: sha256(body),
        };
    }
    for (const [id, override] of Object.entries(gateOverrides)) {
        gates[id] = { ...gates[id], ...override };
    }
    await writeFile(join(dir, 'gates.json'), `${JSON.stringify({ gates }, null, 2)}\n`, 'utf8');
    await writeFile(join(dir, 'digests.json'), `${JSON.stringify({
        web: DIGEST, sandbox: DIGEST, sqlWorker: DIGEST, gateway: DIGEST,
    }, null, 2)}\n`, 'utf8');
    await writeFile(join(dir, 'approvers.json'), `${JSON.stringify([
        { role: 'operations', name: 'Ops Fixture', approvedAt: APPROVAL_TIME },
        { role: 'product-owner', name: 'Owner Fixture', approvedAt: APPROVAL_TIME },
    ], null, 2)}\n`, 'utf8');
    await writeFile(join(dir, 'feature-flags.json'), `${JSON.stringify([
        { key: 'CONTEST_ENABLED', state: 'off' },
    ], null, 2)}\n`, 'utf8');
    return {
        dir,
        gates: join(dir, 'gates.json'),
        digests: join(dir, 'digests.json'),
        approvers: join(dir, 'approvers.json'),
        featureFlags: join(dir, 'feature-flags.json'),
    };
}

function evidenceArgs(paths) {
    return [
        '--evidence-root', paths.dir,
        '--gates', paths.gates,
        '--digests', paths.digests,
        '--approvers', paths.approvers,
        '--feature-flags', paths.featureFlags,
    ];
}

test('a dirty worktree is never releasable and names the exact reason', async () => {
    const repo = await makeRepo({ dirtyEntries: 2 });
    const dossier = parseRun(runDossier(repo));

    assert.equal(dossier.releasable, false);
    assert.equal(dossier.candidate.worktree.dirty, true);
    assert.equal(dossier.candidate.worktree.untracked, 2);
    assert.equal(dossier.candidate.worktree.tracked, 0);
    assert.ok(dossier.reasons.includes('worktree-dirty-2-entries'), dossier.reasons.join(','));
});

test('a hostile GIT_DIR/GIT_WORK_TREE cannot hide the real dirty tree', async () => {
    const cleanRepo = await makeRepo();
    const dirtyRepo = await makeRepo({ dirtyEntries: 1 });
    // Point every ambient git override at the clean repo. If the generator
    // inherited them, it would inspect the clean tree and report `dirty:false`.
    const hostileEnv = {
        GIT_DIR: join(cleanRepo, '.git'),
        GIT_WORK_TREE: cleanRepo,
        GIT_INDEX_FILE: join(cleanRepo, '.git', 'index'),
        GIT_OBJECT_DIRECTORY: join(cleanRepo, '.git', 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: join(cleanRepo, '.git', 'objects'),
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.worktree',
        GIT_CONFIG_VALUE_0: cleanRepo,
    };

    const dossier = parseRun(runDossier(dirtyRepo, [], hostileEnv));

    assert.equal(dossier.candidate.worktree.dirty, true);
    assert.equal(dossier.candidate.worktree.entries, 1);
    assert.equal(dossier.releasable, false);
    assert.ok(dossier.reasons.includes('worktree-dirty-1-entries'), dossier.reasons.join(','));
});

test('a clean fixture yields a structurally valid dossier with explicit NOT_RUN fields', async () => {
    const repo = await makeRepo();
    const result = runDossier(repo);
    const dossier = parseRun(result);

    assert.equal(dossier.schemaVersion, 1);
    assert.equal(dossier.trustModel, TRUST_MODEL);
    assert.match(dossier.candidate.commit, /^[0-9a-f]{40}$/);
    assert.equal(typeof dossier.candidate.branch, 'string');
    assert.ok(dossier.candidate.branch.length > 0);
    assert.equal(dossier.candidate.worktree.dirty, false);
    assert.equal(dossier.candidate.worktree.entries, 0);
    assert.equal(dossier.lockfile.path, 'package-lock.json');
    assert.equal(dossier.lockfile.status, 'PRESENT');
    assert.match(dossier.lockfile.sha256, /^[0-9a-f]{64}$/);

    assert.equal(dossier.content.version, `${EXPECTED_PROBLEMS}/${EXPECTED_ALGORITHM_PAIRS}`);
    assert.equal(dossier.content.problems, EXPECTED_PROBLEMS);
    assert.equal(dossier.content.algorithmPairs, EXPECTED_ALGORITHM_PAIRS);
    assert.deepEqual(Object.keys(dossier.content.pillars), ['algorithms', 'sql', 'systemDesign', 'designPatterns']);
    assert.equal(dossier.content.pillars.algorithms.pairs, 3 * 4);
    assert.equal(dossier.content.pillars.sql.pairs, 2 * 2);
    assert.equal(dossier.content.pillars.systemDesign.pairs, 1 * 1);
    assert.equal(dossier.content.pillars.designPatterns.pairs, 1 * 4);

    for (const role of ['web', 'sandbox', 'sqlWorker', 'gateway']) {
        assert.equal(dossier.images.digests[role], 'NOT_RUN', role);
    }
    assert.deepEqual(Object.keys(dossier.gates.results), GATE_IDS);
    for (const [id, gate] of Object.entries(dossier.gates.results)) {
        assert.equal(gate.status, 'NOT_RUN', id);
        assert.equal(gate.evidence, 'NOT_RUN', id);
        assert.equal(gate.evidenceVerified, 'NOT_RUN', id);
    }
    assert.deepEqual(dossier.requiredApprovers, ['operations', 'product-owner']);
    assert.deepEqual(dossier.approvers, []);
    assert.equal(dossier.releasable, false);
    assert.ok(dossier.reasons.includes('image-digests-not-recorded'));
    assert.ok(dossier.reasons.includes('gate-G7-not-run'));
    assert.ok(dossier.reasons.includes('no-approver-supplied'));
    // Portable output: no absolute host path may appear in the dossier.
    assert.equal(result.stdout.includes(resolve(repo)), false, 'dossier must not leak a host path');
});

test('clean tree with verified hashes and fresh approvals is releasable', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo);
    const dossier = parseRun(runDossier(repo, evidenceArgs(paths)));

    assert.equal(dossier.releasable, true);
    assert.equal(dossier.trustModel, TRUST_MODEL);
    assert.deepEqual(dossier.reasons, []);
    assert.equal(dossier.images.source, 'operator-supplied');
    assert.equal(dossier.images.digests.web, DIGEST);
    assert.equal(dossier.featureFlags.source, 'operator-supplied');
    assert.equal(dossier.gates.supplied, true);
    for (const [id, gate] of Object.entries(dossier.gates.results)) {
        assert.equal(gate.status, 'PASS', id);
        assert.equal(gate.evidenceVerified, true, id);
        assert.equal(gate.runAt, GATE_RUN_AT, id);
        assert.match(gate.evidenceSha256, /^[0-9a-f]{64}$/, id);
    }
    assert.deepEqual(dossier.approvers.map((entry) => entry.role), ['operations', 'product-owner']);
});

test('a PASS claim without command and evidence is downgraded, not trusted', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo, { gateOverrides: { G3: { command: '', evidence: '' } } });
    const dossier = parseRun(runDossier(repo, evidenceArgs(paths)));

    assert.equal(dossier.releasable, false);
    assert.equal(dossier.gates.results.G3.declaredStatus, 'PASS');
    assert.equal(dossier.gates.results.G3.status, 'NOT_RUN');
    assert.ok(dossier.reasons.includes('gate-G3-pass-without-evidence'), dossier.reasons.join(','));
});

test('a PASS needs a supplied evidence root even when the claim looks complete', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo);
    const dossier = parseRun(runDossier(repo, [
        '--gates', paths.gates,
        '--digests', paths.digests,
        '--approvers', paths.approvers,
        '--feature-flags', paths.featureFlags,
    ]));

    assert.equal(dossier.releasable, false);
    assert.ok(dossier.reasons.includes('evidence-root-not-supplied'), dossier.reasons.join(','));
    assert.equal(dossier.gates.results.G1.status, 'NOT_RUN');
    assert.equal(dossier.gates.results.G1.reason, 'evidence-root-not-supplied');
});

test('a mismatched or zero evidence hash blocks the candidate', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo, { gateOverrides: { G2: { evidenceSha256: 'aa'.repeat(32) } } });
    const mismatch = parseRun(runDossier(repo, evidenceArgs(paths)));

    assert.equal(mismatch.releasable, false);
    assert.ok(mismatch.reasons.includes('gate-G2-evidence-hash-mismatch'), mismatch.reasons.join(','));
    assert.equal(mismatch.gates.results.G2.evidenceVerified, false);

    const zeroPaths = await writeEvidenceSet(repo, { gateOverrides: { G4: { evidenceSha256: '0'.repeat(64) } } });
    const zero = parseRun(runDossier(repo, evidenceArgs(zeroPaths)));
    assert.equal(zero.releasable, false);
    assert.ok(zero.reasons.includes('gate-G4-evidence-sha-invalid'), zero.reasons.join(','));
});

test('traversal and absolute evidence paths are rejected before reading', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo, { gateOverrides: { G1: { evidence: `../outside-${basename(repo)}.txt` } } });
    // A readable canary outside the evidence root proves the path was rejected,
    // not merely unreadable.
    const outside = join(paths.dir, '..', `outside-${basename(repo)}.txt`);
    await writeFile(outside, `${SECRET_CANARY}\n`, 'utf8');

    const traversal = runDossier(repo, evidenceArgs(paths));
    const dossier = parseRun(traversal);
    assert.equal(dossier.releasable, false);
    assert.ok(dossier.reasons.includes('gate-G1-evidence-path-rejected'), dossier.reasons.join(','));
    assert.equal(`${traversal.stdout}${traversal.stderr}`.includes(SECRET_CANARY), false, 'outside file was read');

    const absolutePaths = await writeEvidenceSet(repo, { gateOverrides: { G3: { evidence: resolve(paths.dir, 'gates/G3.log') } } });
    const absolute = parseRun(runDossier(repo, evidenceArgs(absolutePaths)));
    assert.equal(absolute.releasable, false);
    assert.ok(absolute.reasons.includes('gate-G3-evidence-path-rejected'), absolute.reasons.join(','));
});

test('an approval older than the newest gate run is refused', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo);
    await writeFile(paths.approvers, `${JSON.stringify([
        { role: 'operations', name: 'Ops Fixture', approvedAt: '2026-12-27T09:00:00.000Z' },
        { role: 'product-owner', name: 'Owner Fixture', approvedAt: APPROVAL_TIME },
    ], null, 2)}\n`, 'utf8');
    const dossier = parseRun(runDossier(repo, evidenceArgs(paths)));

    assert.equal(dossier.releasable, false);
    assert.ok(dossier.reasons.includes('approvers-predate-gates'), dossier.reasons.join(','));
});

test('missing digests and a missing approver role block a clean candidate', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo);
    const digests = JSON.parse(readFileSync(paths.digests, 'utf8'));
    delete digests.gateway;
    await writeFile(paths.digests, `${JSON.stringify(digests, null, 2)}\n`, 'utf8');
    await writeFile(paths.approvers, `${JSON.stringify([
        { role: 'operations', name: 'Ops Fixture', approvedAt: APPROVAL_TIME },
    ], null, 2)}\n`, 'utf8');

    const dossier = parseRun(runDossier(repo, evidenceArgs(paths)));

    assert.equal(dossier.releasable, false);
    assert.equal(dossier.images.digests.gateway, 'NOT_RUN');
    assert.ok(dossier.reasons.includes('image-digest-not-recorded-gateway'));
    assert.ok(dossier.reasons.includes('approver-product-owner-missing'));
});

test('a secret canary in the lockfile or the environment is never emitted', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo);
    // A dot-env-like file proves the generator does not slurp configuration files.
    await writeFile(join(repo, 'secrets-fixture-canary.txt'), `${SECRET_CANARY}\n`, 'utf8');

    const result = runDossier(repo, evidenceArgs(paths));
    assert.equal(result.status, 0);
    const combined = `${result.stdout}${result.stderr}`;
    assert.equal(combined.includes(SECRET_CANARY), false, 'lockfile/secret-file canary leaked');
    assert.equal(combined.includes(ENV_CANARY), false, 'environment canary leaked');
    // The lockfile itself still carries the canary; only its hash leaves the process.
    assert.equal(readFileSync(join(repo, 'package-lock.json'), 'utf8').includes(SECRET_CANARY), true);
});

test('two runs over the same tree are byte-identical', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo);

    const first = runDossier(repo, evidenceArgs(paths));
    const second = runDossier(repo, evidenceArgs(paths));
    assert.equal(first.status, 0);
    assert.equal(second.status, 0);
    assert.equal(first.stdout, second.stdout);
});

test('the generator does not mutate the repository it inspects', async () => {
    const repo = await makeRepo({ dirtyEntries: 1 });
    const head = git(repo, ['rev-parse', 'HEAD']);
    const status = git(repo, ['status', '--porcelain=v1', '--untracked-files=all']);
    const refs = git(repo, ['for-each-ref', '--format=%(refname)']);

    runDossier(repo);

    assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
    assert.equal(git(repo, ['status', '--porcelain=v1', '--untracked-files=all']), status);
    assert.equal(git(repo, ['for-each-ref', '--format=%(refname)']), refs);
});

test('a directory without git is an input error, not a candidate', async () => {
    const dir = await mkdtemp(join(TEMP_ROOT, 'candidate-dossier-nogit-'));
    const result = runDossier(dir);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /CANDIDATE_DOSSIER_FAIL: not-a-git-work-tree/);
    assert.equal(`${result.stdout}${result.stderr}`.includes(ENV_CANARY), false);
});

test('unknown gate ids and malformed digests are refused without echoing the value', async () => {
    const repo = await makeRepo();
    const paths = await writeEvidenceSet(repo, { gateOverrides: { G9: { status: 'PASS' } } });

    const unknownGate = runDossier(repo, evidenceArgs(paths));
    assert.equal(unknownGate.status, 2);
    assert.match(unknownGate.stderr, /gates-unknown-id: G9/);

    const secretDigest = 'sha256:not-a-digest-but-secretish-value';
    const badDigestPath = join(paths.dir, 'bad-digests.json');
    await writeFile(badDigestPath, `${JSON.stringify({ web: secretDigest })}\n`, 'utf8');
    const badDigests = runDossier(repo, ['--digests', badDigestPath]);
    assert.equal(badDigests.status, 2);
    assert.match(badDigests.stderr, /invalid-image-digest: web/);
    assert.equal(badDigests.stderr.includes(secretDigest), false);
});

test('--require-releasable fails the run for an incomplete candidate', async () => {
    const repo = await makeRepo();
    const result = runDossier(repo, ['--require-releasable']);

    assert.equal(result.status, 1);
    const dossier = JSON.parse(result.stdout);
    assert.equal(dossier.releasable, false);
    assert.ok(dossier.reasons.length > 0);
});
