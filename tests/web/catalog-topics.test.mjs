import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    CATALOG_TOPICS,
    UNCATEGORIZED_TOPIC,
    classifyProblemTopicId,
    matchesCatalogTopic,
    buildTopicSelectGroups,
    groupProblemsByTopic,
    topicLabel,
} from '../../apps/web/src/domain/catalog-topics.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function loadAllSeededProblems() {
    const out = [];
    function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.json') && entry.name !== 'catalog.json') {
                const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
                if (raw && typeof raw === 'object' && typeof raw.mode === 'string') out.push(raw);
            }
        }
    }
    walk(path.join(ROOT, 'content', 'problems'));
    return out;
}

test('catalog-topics classifies all 99 seeded problems into non-empty structured topics with zero uncategorized gaps', () => {
    const all = loadAllSeededProblems();
    assert.equal(all.length, 99, 'expected 99 seeded problems in content/problems');

    const uncategorized = [];
    const counts = new Map();
    for (const problem of all) {
        const id = classifyProblemTopicId(problem);
        counts.set(id, (counts.get(id) || 0) + 1);
        if (id === UNCATEGORIZED_TOPIC.id) uncategorized.push(problem.title || problem.slug);
    }

    assert.deepEqual(uncategorized, [], `seeded problems should not fall into uncategorized: ${uncategorized.join(', ')}`);
    for (const topic of CATALOG_TOPICS) {
        assert.ok((counts.get(topic.id) || 0) > 0, `topic ${topic.id} must match at least 1 seeded problem`);
        assert.ok(topicLabel(topic, 'vi').length > 2);
        assert.ok(topicLabel(topic, 'en').length > 2);
    }
});

test('buildTopicSelectGroups and groupProblemsByTopic preserve 1-to-1 totals and support uncategorized fallback', () => {
    const all = loadAllSeededProblems();
    const viSelect = buildTopicSelectGroups(all, '', 'vi');
    assert.equal(viSelect.totalCount, 99);
    assert.equal(viSelect.groups.length, 4);
    assert.equal(viSelect.uncategorized, null);

    const sumFromSelect = viSelect.groups.reduce(
        (acc, grp) => acc + grp.options.reduce((inner, opt) => inner + opt.count, 0),
        0,
    );
    assert.equal(sumFromSelect, 99);

    const grouped = groupProblemsByTopic(all, '', 'en');
    const sumFromGrouped = grouped.reduce((acc, grp) => acc + grp.totalCount, 0);
    assert.equal(sumFromGrouped, 99);

    const customProblem = { problemId: 999, mode: 'function', tags: [], title: 'Custom Mystery' };
    assert.equal(classifyProblemTopicId(customProblem), UNCATEGORIZED_TOPIC.id);
    assert.equal(matchesCatalogTopic(customProblem, UNCATEGORIZED_TOPIC.id), true);
    assert.equal(matchesCatalogTopic(customProblem, 'algo-dp'), false);

    const withCustom = buildTopicSelectGroups([...all, customProblem], '', 'vi');
    assert.equal(withCustom.uncategorized?.count, 1);
    assert.equal(withCustom.uncategorized?.label, 'Chưa phân loại');
});
