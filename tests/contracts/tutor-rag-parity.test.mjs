import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

test('tutor-rag-v1 JSON Schema defines unified contract surface', () => {
    const schema = JSON.parse(read('packages/contracts/schema/tutor-rag-v1.schema.json'));
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.$defs.contractVersion.const, 1);
    assert.deepEqual(schema.$defs.pillar.enum, ['algorithm', 'sql', 'patterns', 'sysdesign']);
    assert.deepEqual(schema.$defs.mode.enum, ['learn', 'practice', 'exam']);
    assert.deepEqual(schema.$defs.tutorAskResponse.properties.mode.enum, [
        'deepseek_rag',
        'static_fallback',
        'denied',
    ]);
    for (const key of ['chunk', 'citation', 'retrievalRequest', 'retrievalResponse', 'tutorAskRequest', 'tutorAskResponse', 'runtimeFlag']) {
        assert.ok(schema.$defs[key], `missing schema $def: ${key}`);
    }
});

test('Kotlin TutorSearchPolicy, Python policy.py, and V0019 share exact pillars, visibilities, and fail-closed default', () => {
    const ktSearch = read('apps/server/modules/tutor/src/main/kotlin/vn/codenavi/tutor/domain/TutorSearchPolicy.kt');
    const ktContext = read('apps/server/modules/tutor/src/main/kotlin/vn/codenavi/tutor/domain/TutorContextPolicy.kt');
    const ktRepo = read('apps/server/modules/tutor/src/main/kotlin/vn/codenavi/tutor/infrastructure/postgres/PostgresTutorRepository.kt');
    const pyPolicy = read('workers/tutor-index/src/codenavi_tutor_index/policy.py');
    const v0019 = read('apps/server/app/src/main/resources/db/migration/V0019__tutor_deepseek_rag_embeddings_and_ops.sql');

    for (const pillar of ['algorithm', 'sql', 'patterns', 'sysdesign']) {
        assert.ok(ktSearch.includes(`"${pillar}"`), `Kotlin missing pillar ${pillar}`);
        assert.ok(v0019.includes(`'${pillar}'`), `V0019 missing pillar ${pillar}`);
    }
    for (const mode of ['learn', 'practice', 'exam']) {
        assert.ok(ktContext.includes(`"${mode}"`), `Kotlin missing mode ${mode}`);
        assert.ok(pyPolicy.includes(`"${mode}"`), `Python missing mode ${mode}`);
    }
    for (const vis of ['hidden_test', 'reference_solution', 'exam_locked']) {
        assert.ok(pyPolicy.includes(`"${vis}"`), `Python missing forbidden visibility ${vis}`);
        assert.ok(ktRepo.includes(`'${vis}'`), `PostgresTutorRepository missing visibility filter ${vis}`);
    }
    assert.match(pyPolicy, /CONTRACT_SCHEMA_VERSION\s*=\s*1/);
    assert.match(v0019, /'tutor_llm_enabled',\s*FALSE/);
    assert.match(v0019, /pg_available_extensions WHERE name = 'vector'/);
    assert.match(v0019, /USING hnsw \(embedding vector_cosine_ops\)/);
});
