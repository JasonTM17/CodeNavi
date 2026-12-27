/**
 * TC-55 — Pure wire codec helpers, node-identity graph encoding and starter/manifest checks.
 * Browser-safe (no node:* imports, no .ts imports).
 *
 * Scope notes:
 * - int64 wire format is `{"$int64":"<decimal>"}` per judge-algorithm contract.ts;
 *   BigInt conversion never passes through Number.
 * - Signed zero: wire literal `-0.0` round-trips to `Object.is(value, -0) === true`.
 * - Graph ID encoding (`encodeGraphWithIds` / `decodeGraphWithIds`) is an
 *   ADDITIONAL pure helper (not part of judge-algorithm's value-array wire codec).
 *   judge-algorithm encodes trees/lists by value arrays (level-order for binary_tree,
 *   node values for linked_list); that wire format intentionally compares by values,
 *   whereas this helper preserves node reference/ID identity for teaching node links.
 */

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

export function encodeInt64(value) {
    let big;
    if (typeof value === 'bigint') big = value;
    else if (typeof value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(value)) big = BigInt(value);
    else if (Number.isSafeInteger(value)) big = BigInt(value);
    else throw new Error('int64 requires a BigInt, decimal string or safe integer');
    if (big < INT64_MIN || big > INT64_MAX) throw new Error('int64 out of range');
    return { $int64: big.toString() };
}

export function decodeInt64(wire) {
    if (!wire || typeof wire !== 'object' || typeof wire.$int64 !== 'string') {
        throw new Error('Expected tagged int64 wire object');
    }
    if (!/^-?(?:0|[1-9]\d*)$/.test(wire.$int64) || wire.$int64 === '-0') throw new Error('Invalid int64 decimal string');
    const big = BigInt(wire.$int64);
    if (big < INT64_MIN || big > INT64_MAX) throw new Error('int64 out of range');
    return big;
}

export function isNegativeZero(value) {
    return typeof value === 'number' && Object.is(value, -0);
}

export function formatWireNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Expected finite number');
    return Object.is(value, -0) ? '-0.0' : String(value);
}

export function assignNodeIds(root, { kind = 'binary_tree' } = {}) {
    const ids = new Map();
    const ordered = [];
    if (kind === 'linked_list') {
        for (let node = root; node; node = node.next) {
            if (ids.has(node)) throw new Error('Cyclic linked list');
            const id = `n${ordered.length}`;
            ids.set(node, id);
            ordered.push({ node, id });
        }
        return ordered.map(({ node, id }, index) => ({
            id,
            value: node.val,
            nextId: ordered[index + 1]?.id ?? null,
        }));
    }
    const queue = root ? [root] : [];
    while (queue.length) {
        const node = queue.shift();
        if (!node) continue;
        if (ids.has(node)) throw new Error('Cyclic or shared-node DAG tree');
        const id = `n${ordered.length}`;
        ids.set(node, id);
        ordered.push({ node, id });
        if (node.left) queue.push(node.left);
        if (node.right) queue.push(node.right);
    }
    return ordered.map(({ node, id }) => ({
        id,
        value: node.val,
        leftId: node.left ? ids.get(node.left) : null,
        rightId: node.right ? ids.get(node.right) : null,
    }));
}

export function encodeGraphWithIds(root, { kind = 'binary_tree' } = {}) {
    if (kind === 'linked_list') {
        const nodes = assignNodeIds(root, { kind });
        return { format: 'cn-graph-ids/1', kind, rootId: nodes[0]?.id ?? null, nodes };
    }
    const nodes = root ? assignNodeIds(root, { kind }) : [];
    return { format: 'cn-graph-ids/1', kind: 'binary_tree', rootId: nodes[0]?.id ?? null, nodes };
}

export function decodeGraphWithIds(encoded) {
    if (!encoded || encoded.format !== 'cn-graph-ids/1' || !Array.isArray(encoded.nodes)) {
        throw new Error('Invalid graph-with-ids payload');
    }
    const byId = new Map();
    for (const entry of encoded.nodes) {
        const node = encoded.kind === 'linked_list'
            ? { id: entry.id, val: entry.value, next: null }
            : { id: entry.id, val: entry.value, left: null, right: null };
        byId.set(entry.id, node);
    }
    for (const entry of encoded.nodes) {
        const node = byId.get(entry.id);
        if (encoded.kind === 'linked_list') {
            node.next = entry.nextId === null ? null : byId.get(entry.nextId);
        } else {
            node.left = entry.leftId === null ? null : byId.get(entry.leftId);
            node.right = entry.rightId === null ? null : byId.get(entry.rightId);
        }
    }
    return encoded.rootId === null ? null : byId.get(encoded.rootId);
}

/** Standard judge-algorithm binary_tree level-order value wire array. */
export function toWireBinaryTreeValues(root) {
    if (!root) return [];
    const out = [];
    const queue = [root];
    while (queue.length) {
        const node = queue.shift();
        if (!node) { out.push(null); continue; }
        out.push(node.val);
        queue.push(node.left || null, node.right || null);
    }
    while (out.length && out[out.length - 1] === null) out.pop();
    return out;
}

/* ------------------------------------------------------------------ *
 * TC-55 illustrative problem family: accumulate 2 and 3 -> 5
 * ------------------------------------------------------------------ */

export const ACCUMULATE_SPECS = Object.freeze({
    stdin_stdout: {
        version: 1,
        mode: 'stdin_stdout',
        comparison: { kind: 'tokens' },
    },
    function: {
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'accumulate' },
        parameters: [{ name: 'values', type: { kind: 'array', items: 'int32' } }],
        returns: 'int32',
        comparison: { kind: 'exact' },
    },
    class_sequence: {
        version: 1,
        mode: 'class_sequence',
        className: 'Accumulator',
        constructorParameters: [],
        methods: [
            { name: 'add', parameters: [{ name: 'value', type: 'int32' }], returns: 'int32' },
            { name: 'getValue', parameters: [], returns: 'int32' },
        ],
        comparison: { kind: 'exact' },
    },
});

export const ACCUMULATE_USER_BODIES = Object.freeze({
    javascript: 'let total = 0; for (const v of values) total += v; return total;',
    python: 'total = 0\nfor v in values:\n    total += v\nreturn total',
    cpp: 'int total = 0; for (int v : values) total += v; return total;',
    java: 'int total = 0; for (int v : values) total += v; return total;',
});

export const ACCUMULATE_CLASS_USER_BODIES = Object.freeze({
    javascript: {
        constructor: 'this.value = 0;',
        add: 'this.value += value; return this.value;',
        getValue: 'return this.value;',
    },
    python: {
        constructor: 'self.value = 0',
        add: 'self.value += value\n        return self.value',
        getValue: 'return self.value',
    },
    cpp: {
        fields: 'public: int value = 0;',
        add: 'int add(int value) { this->value += value; return this->value; }',
        getValue: 'int getValue() { return value; }',
    },
    java: {
        fields: 'private int value = 0;',
        add: 'public int add(int value) { this.value += value; return this.value; }',
        getValue: 'public int getValue() { return this.value; }',
    },
});

export const ACCUMULATE_SOURCES = Object.freeze({
    stdin_stdout: Object.freeze({
        javascript: "const [a, b] = require('node:fs').readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);\nconsole.log(a + b);\n",
        python: 'import sys\na, b = map(int, sys.stdin.read().split())\nprint(a + b)\n',
        cpp: '#include <iostream>\nint main() { int a, b; std::cin >> a >> b; std::cout << (a + b) << "\\n"; return 0; }\n',
        java: 'import java.util.*;\npublic class Main {\n    public static void main(String[] args) {\n        Scanner s = new Scanner(System.in);\n        System.out.println(s.nextInt() + s.nextInt());\n    }\n}\n',
    }),
    function: Object.freeze({
        javascript: `// BEGIN LEARNER\nfunction accumulate(values) {\n${ACCUMULATE_USER_BODIES.javascript}\n}\n// END LEARNER\nmodule.exports = { accumulate };\n`,
        python: `def accumulate(values):\n    total = 0\n    for v in values:\n        total += v\n    return total\n`,
        cpp: `int accumulate(std::vector<int> values) {\n    ${ACCUMULATE_USER_BODIES.cpp}\n}\n`,
        java: `public class Solution {\n    public static int accumulate(java.util.List<Integer> values) {\n        ${ACCUMULATE_USER_BODIES.java}\n    }\n}\n`,
    }),
    class_sequence: Object.freeze({
        javascript: 'class Accumulator {\n    constructor() { this.value = 0; }\n    add(value) { this.value += value; return this.value; }\n    getValue() { return this.value; }\n}\nmodule.exports = { Accumulator };\n',
        python: 'class Accumulator:\n    def __init__(self):\n        self.value = 0\n    def add(self, value):\n        self.value += value\n        return self.value\n    def getValue(self):\n        return self.value\n',
        cpp: 'class Accumulator { public: int value = 0; int add(int value) { this->value += value; return this->value; } int getValue() { return value; } };\n',
        java: 'public class Accumulator { private int value = 0; public int add(int value) { this.value += value; return this.value; } public int getValue() { return this.value; } }\n',
    }),
});

/** Starter templates with an explicit learner-editable region separate from harness wrappers. */
export const ACCUMULATE_STARTERS = Object.freeze({
    function: Object.freeze({
        javascript: '// BEGIN LEARNER\nfunction accumulate(values) {\n  // TODO: learner edits only this body\n  return 0;\n}\n// END LEARNER\nmodule.exports = { accumulate };\n',
        python: 'def accumulate(values):\n    # BEGIN LEARNER\n    return 0  # TODO: learner edits\n    # END LEARNER\n',
        cpp: 'int accumulate(std::vector<int> values) {\n    // BEGIN LEARNER\n    return 0; // TODO: learner edits\n    // END LEARNER\n}\n',
        java: 'public class Solution {\n    public static int accumulate(java.util.List<Integer> values) {\n        // BEGIN LEARNER\n        return 0; // TODO: learner edits\n        // END LEARNER\n    }\n}\n',
    }),
});

/** Compose learner body inside the editable function region (never touches harness files). */
export function composeFunctionSource(runtime, userBody) {
    switch (runtime) {
        case 'javascript':
            return `// BEGIN LEARNER\nfunction accumulate(values) {\n  ${userBody}\n}\n// END LEARNER\nmodule.exports = { accumulate };\n`;
        case 'python':
            return `def accumulate(values):\n${String(userBody).split('\n').map((l) => '    ' + l).join('\n')}\n`;
        case 'cpp':
            return `int accumulate(std::vector<int> values) {\n    ${userBody}\n}\n`;
        case 'java':
            return `public class Solution {\n    public static int accumulate(java.util.List<Integer> values) {\n        ${userBody}\n    }\n}\n`;
        default:
            throw new Error(`Unsupported runtime: ${runtime}`);
    }
}

export const ACCUMULATE_INPUTS = Object.freeze({
    stdin_stdout: '2 3\n',
    function: Object.freeze([[2, 3]]),
    class_sequence: Object.freeze({
        operations: ['Accumulator', 'add', 'add', 'getValue'],
        arguments: [[], [2], [3], []],
    }),
    class_sequence_expected: Object.freeze([null, 2, 5, 5]),
    class_sequence_fresh: Object.freeze({
        operations: ['Accumulator', 'getValue'],
        arguments: [[], []],
    }),
    class_sequence_fresh_expected: Object.freeze([null, 0]),
});

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitParams(paramText) {
    const trimmed = paramText.trim();
    if (!trimmed || trimmed === 'self') return [];
    const parts = [];
    let depth = 0;
    let current = '';
    for (const ch of trimmed) {
        if (ch === '<' || ch === '(' || ch === '[') depth += 1;
        if (ch === '>' || ch === ')' || ch === ']') depth -= 1;
        if (ch === ',' && depth === 0) { parts.push(current.trim()); current = ''; }
        else current += ch;
    }
    if (current.trim()) parts.push(current.trim());
    return parts.filter((p) => p !== 'self' && p !== 'this');
}

function findSignatureParamLists(source, name, runtime, isFreeFunction) {
    const n = escapeRegExp(name);
    const patterns = {
        javascript: isFreeFunction
            ? [new RegExp(`function\\s+${n}\\s*\\(([^)]*)\\)`), new RegExp(`(?:const|let|var)\\s+${n}\\s*=\\s*\\(([^)]*)\\)\\s*=>`)]
            : [new RegExp(`(?:^|[\\n{};])\\s*${n}\\s*\\(([^)]*)\\)\\s*\\{`, 'g')],
        python: [new RegExp(`def\\s+${n}\\s*\\(([^)]*)\\)\\s*:`)],
        cpp: [new RegExp(`(?:^|[\\n{};])\\s*(?:[A-Za-z_][A-Za-z0-9_:<>,\\s*&]*\\s+)?${n}\\s*\\(([^)]*)\\)\\s*(?:const\\s*)?[\\{;]`, 'g')],
        java: [new RegExp(`\\b${n}\\s*\\(([^)]*)\\)\\s*\\{`)],
    };
    const found = [];
    for (const re of patterns[runtime] || []) {
        for (const match of source.matchAll(re.flags.includes('g') ? re : new RegExp(re.source, re.flags + 'g'))) {
            found.push(splitParams(match[1]));
        }
    }
    return found;
}

/**
 * Pure starter-vs-manifest consistency check: function name, parameter arity,
 * className presence and method names. `spec` is the manifest spec (validated
 * separately with judge-algorithm's validateAlgorithmSpec).
 */
export function checkStarterAgainstSpec(spec, source, runtime) {
    const reasons = [];
    const text = String(source ?? '');
    if (!text.trim()) reasons.push('empty_starter_source');
    if (!['javascript', 'python', 'cpp', 'java'].includes(runtime)) {
        reasons.push(`unsupported_runtime:${runtime}`);
        return { ok: false, reasons, runtime, problemReadable: true };
    }
    if (spec.mode === 'function') {
        const inv = spec.invocation || {};
        const expectedName = inv.kind === 'function' ? inv.functionName : inv.methodName;
        if (!expectedName) reasons.push('missing_function_name_in_spec');
        const expectedArity = Array.isArray(spec.parameters) ? spec.parameters.length : -1;
        const signatures = findSignatureParamLists(text, expectedName, runtime, inv.kind === 'function');
        if (!signatures.length) reasons.push(`starter_missing_function:${expectedName}`);
        else if (!signatures.some((p) => p.length === expectedArity)) reasons.push(`parameter_arity_mismatch:expected_${expectedArity}`);
        if (inv.kind === 'method' && inv.className && !new RegExp(`class\\s+${escapeRegExp(inv.className)}\\b`).test(text)) {
            reasons.push(`starter_missing_class:${inv.className}`);
        }
    } else if (spec.mode === 'class_sequence') {
        if (!new RegExp(`class\\s+${escapeRegExp(spec.className || '')}\\b`).test(text)) {
            reasons.push(`starter_missing_class:${spec.className}`);
        }
        for (const method of spec.methods || []) {
            if (method.name === spec.className) continue;
            const signatures = findSignatureParamLists(text, method.name, runtime, false);
            if (!signatures.length) reasons.push(`missing_method:${method.name}`);
            else if (!signatures.some((p) => p.length === method.parameters.length)) {
                reasons.push(`method_arity_mismatch:${method.name}`);
            }
        }
    }
    return {
        ok: reasons.length === 0,
        reasons,
        runtime,
        mode: spec.mode,
        problemReadable: true,
    };
}

/** Phase 55 fallback policy: lock only the mismatched (problem, runtime) pair, keep statement readable. */
export function runtimePairAvailability(spec, source, runtime) {
    const check = checkStarterAgainstSpec(spec, source, runtime);
    return {
        problemReadable: true,
        starterEditable: check.ok,
        allowRun: check.ok,
        allowSubmit: check.ok,
        lockedPair: check.ok ? null : { mode: spec.mode, runtime, reasons: check.reasons },
    };
}
