/**
 * End-to-End Chromium QA orchestrator against the real standalone CodeNavi backend + modular frontend.
 * Suites live under `tests/e2e/suites/{auth,catalog,ide,game,contest}.mjs` with shared harness in `suites/harness.mjs`.
 * Preserves all CLI flags (`--continue-on-fail`, `CODENAVI_E2E_CONTINUE_ON_FAIL`, `CODENAVI_E2E_ONLY`),
 * exit codes (`0` pass, `1` fail, `2` blocked/filtered), and `artifacts/ui/browser-report.json`.
 */
import { createE2EHarness } from './suites/harness.mjs';
import { runAuthSuite } from './suites/auth.mjs';
import { runCatalogSuite } from './suites/catalog.mjs';
import { runContestSuite } from './suites/contest.mjs';
import { runGameSuite } from './suites/game.mjs';
import { runIdeSuite } from './suites/ide.mjs';

const SUITES = {
    catalog: runCatalogSuite,
    auth: runAuthSuite,
    ide: runIdeSuite,
    game: runGameSuite,
    contest: runContestSuite,
};

const continueOnFail =
    process.argv.includes('--continue-on-fail') ||
    ['1', 'true', 'yes'].includes(String(process.env.CODENAVI_E2E_CONTINUE_ON_FAIL || '').toLowerCase());

const onlyFilter = (process.env.CODENAVI_E2E_ONLY || '').trim();

const suiteArg = process.argv.find((arg) => arg.startsWith('--suite='));
const selectedSuites = suiteArg
    ? suiteArg.slice('--suite='.length).split(',').map((s) => s.trim()).filter(Boolean)
    : Object.keys(SUITES);

for (const name of selectedSuites) {
    if (!Object.hasOwn(SUITES, name)) {
        console.error(`Unknown E2E suite "${name}". Expected one of: ${Object.keys(SUITES).join(', ')}`);
        process.exit(2);
    }
}

const ctx = await createE2EHarness({ continueOnFail, onlyFilter });
let caughtError;
try {
    for (const name of selectedSuites) {
        await SUITES[name](ctx);
    }
    ctx.assertCleanRun();
} catch (error) {
    caughtError = error;
    console.error(error);
} finally {
    const exitCode = await ctx.finalize(caughtError);
    if (suiteArg && selectedSuites.length < Object.keys(SUITES).length && !exitCode) {
        console.log(`BLOCKED: partial suite run (--suite=${selectedSuites.join(',')}) is not the full E2E gate.`);
        process.exitCode = 2;
    } else if (exitCode) {
        process.exitCode = exitCode;
    }
}
