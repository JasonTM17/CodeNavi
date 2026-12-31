import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeDesignPatternStructure } from '../../packages/judge-patterns/src/index.ts';
import type { StructuralRule } from '../../packages/judge-patterns/src/index.ts';

test('C15 JS template interpolation cannot hide type dispatch (TS oracle parity)', () => {
    const rule: StructuralRule = { id: 'dispatch', kind: 'forbid_type_dispatch', targets: ['Context'] };
    const source = `class Context {
        run(kind) {
            return \`\${(() => { if (kind === 'a') { return 1; } else if (kind === 'b') { return 2; } return 3; })()}\`;
        }
    }`;
    const res = analyzeDesignPatternStructure(source, 'javascript', [rule]);
    assert.equal(res.passed, false);
    assert.equal(res.reasonCode, 'ANTI_PATTERN_TYPE_SWITCH_DETECTED');
});

test('C15 Java forbiddenPublicFields oracle behavior matches the Go rule', () => {
    const rule: StructuralRule = {
        id: 'encap', kind: 'require_encapsulation', classesToCheck: ['Context'],
        forbiddenPublicFields: ['strategy', 'status'],
    } as StructuralRule;
    const cases: Array<[string, string, boolean]> = [
        ['private forbidden field', 'class Context { private final String strategy; }', true],
        ['package-private forbidden field', 'class Context { String strategy; }', false],
        ['public static final forbidden field', 'class Context { public static final String strategy = "x"; }', false],
        ['interface method not field', 'interface Context { int run(); }', true],
    ];
    for (const [name, source, passed] of cases) {
        const res = analyzeDesignPatternStructure(source, 'java', [rule]);
        assert.equal(res.passed, passed, `${name}: ${JSON.stringify(res.checks)}`);
    }
});
