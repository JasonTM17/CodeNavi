import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHintContent } from '../../apps/web/src/features/game/hint-panel.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)), 'content/problems/design-patterns');
const patternDirs = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, 'problem.json')))
    .map((entry) => entry.name)
    .sort();

function assertPair(value, label) {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${label} must be a localized pair`);
    assert.equal(typeof value.vi, 'string', `${label}.vi must be a string`);
    assert.equal(typeof value.en, 'string', `${label}.en must be a string`);
    assert.ok(value.vi.trim().length > 0, `${label}.vi must not be empty`);
    assert.ok(value.en.trim().length > 0, `${label}.en must not be empty`);
    assert.notEqual(value.vi.trim(), value.en.trim(), `${label} must actually be translated`);
}

test('all design pattern packs publish Vietnamese and English blueprint, trade-off and phase metadata', () => {
    assert.equal(patternDirs.length, 15);
    for (const dir of patternDirs) {
        const problem = JSON.parse(readFileSync(join(root, dir, 'problem.json'), 'utf8'));
        const dp = problem.designPattern;
        const label = (field) => `${dir} ${field}`;
        assertPair(dp.antiPattern.name, label('antiPattern.name'));
        assertPair(dp.antiPattern.smell, label('antiPattern.smell'));
        if (dp.antiPattern.symptoms !== undefined) {
            assert.ok(Array.isArray(dp.antiPattern.symptoms) && dp.antiPattern.symptoms.length > 0);
            dp.antiPattern.symptoms.forEach((symptom, index) => assertPair(symptom, label(`antiPattern.symptoms[${index}]`)));
        }
        assertPair(dp.tradeoffs.whenToUse, label('tradeoffs.whenToUse'));
        for (const listKey of ['pros', 'cons']) {
            assert.ok(Array.isArray(dp.tradeoffs[listKey]) && dp.tradeoffs[listKey].length > 0);
            dp.tradeoffs[listKey].forEach((entry, index) => assertPair(entry, label(`tradeoffs.${listKey}[${index}]`)));
        }
        for (const phaseKey of ['phaseA', 'phaseB', 'phaseC']) {
            const phase = dp.phases[phaseKey];
            assert.ok(phase, `${dir} missing ${phaseKey}`);
            assertPair(phase.title, label(`${phaseKey}.title`));
            assertPair(phase.description, label(`${phaseKey}.description`));
        }
        const viHints = buildHintContent(problem, 'vi');
        const enHints = buildHintContent(problem, 'en');
        assert.match(viHints.nudge, new RegExp(dp.phases.phaseA.title.vi.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match(viHints.diagram, new RegExp(dp.phases.phaseA.description.vi.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match(enHints.nudge, new RegExp(dp.phases.phaseA.title.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.match(enHints.diagram, new RegExp(dp.phases.phaseA.description.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
        assert.doesNotMatch(viHints.diagram, new RegExp(dp.phases.phaseA.description.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
});
