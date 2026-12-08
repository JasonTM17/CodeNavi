import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
    createPatternExecutor,
    PATTERN_RUNTIMES,
} from '../../packages/judge-patterns/src/index.ts';

if (process.env.CODENAVI_LOCAL_PATTERN_CERT !== '1') {
    throw new Error('catalog-live.integration.ts requires CODENAVI_LOCAL_PATTERN_CERT=1');
}

const base = new URL('../../content/problems/design-patterns/', import.meta.url);
const folders = readdirSync(base).filter((name) => /^\d\d-/.test(name)).sort();
const execute = createPatternExecutor({ allowLocalCert: true });

let totalReferenceAC = 0;
let totalRunModeAC = 0;
let totalMutantsWA = 0;

for (const folder of folders) {
    test(`${folder}: 4-runtime live certification (4 reference AC, 4 run-mode AC, 8 mutants WA)`, async () => {
        const manifest = JSON.parse(readFileSync(new URL(`${folder}/problem.json`, base), 'utf8'));

        for (const runtimeId of PATTERN_RUNTIMES) {
            const submitResult = await execute({
                mode: 'design_pattern',
                runtimeId,
                source: manifest.referenceSolutions[runtimeId],
                purpose: 'submit',
                execution: {
                    designPattern: manifest.designPattern,
                    limits: manifest.limits,
                    testcases: manifest.testcases,
                },
            });
            assert.equal(
                submitResult.verdict,
                'AC',
                `${folder} [${runtimeId}] reference failed: ${submitResult.verdict} (${submitResult.reasonCode}) ${JSON.stringify(submitResult.designPatternPreview)}`,
            );
            assert.equal(submitResult.designPatternPreview.phases?.phaseA?.passed, true);
            assert.equal(submitResult.designPatternPreview.phases?.phaseB?.passed, true);
            assert.equal(submitResult.designPatternPreview.phases?.phaseC?.passed, true);
            totalReferenceAC++;

            const runResult = await execute({
                mode: 'design_pattern',
                runtimeId,
                source: manifest.referenceSolutions[runtimeId],
                purpose: 'run',
                execution: {
                    designPattern: manifest.designPattern,
                    limits: manifest.limits,
                    testcases: manifest.samples,
                },
            });
            assert.equal(runResult.verdict, 'AC', `${folder} [${runtimeId}] run mode failed: ${runResult.reasonCode}`);
            assert.equal(Object.hasOwn(runResult.designPatternPreview.phases || {}, 'phaseC'), false);
            totalRunModeAC++;

            for (let idx = 0; idx < manifest.mutantSolutions[runtimeId].length; idx++) {
                const mutantSource = manifest.mutantSolutions[runtimeId][idx];
                const mutantResult = await execute({
                    mode: 'design_pattern',
                    runtimeId,
                    source: mutantSource,
                    purpose: 'submit',
                    execution: {
                        designPattern: manifest.designPattern,
                        limits: manifest.limits,
                        testcases: manifest.testcases,
                    },
                });
                assert.equal(
                    mutantResult.verdict,
                    'WA',
                    `${folder} [${runtimeId}] mutant #${idx + 1} returned ${mutantResult.verdict} (${mutantResult.reasonCode}) instead of WA`,
                );
                totalMutantsWA++;
            }
        }
    });
}

test('live corpus totals cover 60 reference AC, 60 run-mode AC, and 120 mutant WA', () => {
    assert.equal(folders.length, 15);
    assert.equal(totalReferenceAC, 60);
    assert.equal(totalRunModeAC, 60);
    assert.equal(totalMutantsWA, 120);
});
