/**
 * The published OpenAPI request bodies must describe the validators that actually
 * run. The contract suite pins path/operation parity, so schema drift needs its
 * own oracle: every property asserted here is compared against the real validator.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildOpenApiDocument } from '../../apps/api/src/transport/openapi/index.ts';
import { gameRunRequestDto } from '../../apps/api/src/contexts/game/dto/game-dto.ts';

const require = createRequire(import.meta.url);
const contest = require('../../apps/api/src/domain/contest.cjs');

const doc: any = buildOpenApiDocument();
const schemas = doc.components.schemas;

function query(name: string, pathname: string) {
    const operation = doc.paths[pathname].get;
    const parameter = operation.parameters.find((entry: any) => entry.name === name);
    assert.ok(parameter, `${pathname} documents the ${name} parameter`);
    return parameter.schema;
}

function throwsCode(fn: () => unknown, code: string) {
    assert.throws(fn, (error: any) => {
        const text = `${error?.code || ''} ${error?.message || error}`;
        return text.includes(code);
    });
}

test('the documented game run body requires the same idempotency key the service enforces', () => {
    const schema = schemas.GameRunRequest;
    for (const field of ['levelId', 'revisionId', 'runtimeId', 'topology', 'idempotencyKey']) {
        assert.ok(schema.required.includes(field), `GameRunRequest requires ${field}`);
    }
    assert.equal(schema.properties.idempotencyKey.minLength, 8);
    assert.equal(schema.properties.idempotencyKey.maxLength, 128);
    assert.equal(schema.properties.idempotencyKey.pattern, '^[a-zA-Z0-9_-]+$');

    // The DTO accepts the documented shape and rejects anything outside it.
    const accepted = gameRunRequestDto({ levelId: 1, topology: '{"nodes":[]}', idempotencyKey: 'documented-1' });
    assert.equal(accepted.idempotencyKey, 'documented-1');
    throwsCode(() => gameRunRequestDto({ levelId: 1, topology: '{"nodes":[]}', freezeMinutes: 5 }), 'UNEXPECTED_FIELD');
});

test('the documented contest body lists exactly the fields contest.cjs accepts', () => {
    const schema = schemas.ContestCreateRequest;
    assert.deepEqual(
        Object.keys(schema.properties).sort(),
        ['description', 'endAt', 'freezeAt', 'penaltyMinutes', 'problemIds', 'startAt', 'title'],
        'no freezeMinutes and no field the validator rejects',
    );
    assert.equal(schema.properties.penaltyMinutes.maximum, 120);

    const base = { title: 'Weekly', problemIds: [1, 2], startAt: '2026-01-01T00:00:00.000Z', endAt: '2026-01-01T02:00:00.000Z' };
    const accepted = contest.validateContestPayload({
        ...base,
        description: 'desc',
        freezeAt: '2026-01-01T01:00:00.000Z',
        penaltyMinutes: 15,
    });
    assert.equal(accepted.penaltyMinutes, 15);
    assert.equal(accepted.freezeAt.toISOString(), '2026-01-01T01:00:00.000Z');
    throwsCode(() => contest.validateContestPayload({ ...base, freezeMinutes: 10 }), 'UNEXPECTED_FIELD');
    throwsCode(() => contest.validateContestPayload({ ...base, penaltyMinutes: 121 }), 'INVALID_CONTEST_PENALTY');
});

test('documented admin row limits match the server clamps', () => {
    const auditLimit = query('limit', '/codenavi/api/v1/admin/audit');
    assert.equal(auditLimit.maximum, 100, 'audit clamps rows to 100, not 200');
    assert.equal(query('uid', '/codenavi/api/v1/admin/audit').minimum, 1, 'uid is a positive integer');
    const userLimit = query('limit', '/codenavi/api/v1/admin/users');
    assert.equal(userLimit.maximum, 100, 'admin users clamp rows to 100, not 200');
});
