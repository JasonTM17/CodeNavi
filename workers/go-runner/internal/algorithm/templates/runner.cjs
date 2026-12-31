'use strict';
// Runs in the contestant sandbox only. This file never receives expected results.
const fs = require('node:fs');
const path = require('node:path');
const base = __dirname;
const contract = JSON.parse(fs.readFileSync(path.join(base, 'contract.json'), 'utf8'));
const limits = { maxDepth: 64, maxElements: 100000, maxBytes: 1048576, maxStringBytes: 262144, maxOperations: 10000, ...contract.limits };
class ListNode { constructor(val = 0, next = null) { this.val = val; this.next = next; } }
class TreeNode { constructor(val = 0, left = null, right = null) { this.val = val; this.left = left; this.right = right; } }
global.ListNode = ListNode;
global.TreeNode = TreeNode;

function decode(value, type) {
    if (typeof type === 'string') return type === 'int64' ? BigInt(value.$int64) : value;
    if (type.kind === 'nullable') return value === null ? null : decode(value, type.value);
    if (type.kind === 'array') return value.map((v) => decode(v, type.items));
    if (type.kind === 'record') return Object.fromEntries(Object.entries(type.fields).map(([key, t]) => [key, decode(value[key], t)]));
    if (type.kind === 'linked_list') {
        let head = null;
        for (let i = value.length - 1; i >= 0; i--) head = new ListNode(decode(value[i], type.items), head);
        return head;
    }
    if (type.kind === 'binary_tree') {
        if (!value.length) return null;
        const root = new TreeNode(decode(value[0], type.items)); const queue = [root];
        let cursor = 0; let index = 1;
        while (cursor < queue.length && index < value.length) {
            const node = queue[cursor++];
            for (const side of ['left', 'right']) {
                if (index < value.length && value[index] !== null) { node[side] = new TreeNode(decode(value[index], type.items)); queue.push(node[side]); }
                index++;
            }
        }
        return root;
    }
    throw Error('Unsupported declared type');
}

function encode(value, type, active = new Set(), depth = 0, budget = { n: 0 }) {
    if (++budget.n > limits.maxElements || depth > limits.maxDepth) throw Error('Output complexity limit');
    if (typeof type === 'string') {
        if (type === 'void') return null;
        if (type === 'null') { if (value !== null) throw Error('Expected null'); return null; }
        if (type === 'int64') { if (typeof value !== 'bigint' || value < -(1n << 63n) || value >= (1n << 63n)) throw Error('Invalid int64'); return { $int64: value.toString() }; }
        if (type === 'int32' && (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)) throw Error('Invalid int32');
        if (type === 'boolean' && typeof value !== 'boolean') throw Error('Invalid boolean');
        if (type === 'float64' && (typeof value !== 'number' || !Number.isFinite(value))) throw Error('Invalid float64');
        if (type === 'string' && (typeof value !== 'string' || Buffer.byteLength(value) > limits.maxStringBytes)) throw Error('Invalid string');
        return value;
    }
    if (type.kind === 'nullable') return value === null ? null : encode(value, type.value, active, depth + 1, budget);
    if (active.has(value)) throw Error('Cyclic output');
    active.add(value);
    try {
        if (type.kind === 'array') { if (!Array.isArray(value) || value.length > limits.maxElements) throw Error('Invalid array'); return value.map((v) => encode(v, type.items, active, depth + 1, budget)); }
        if (type.kind === 'record') {
            if (!value || Object.keys(value).length !== Object.keys(type.fields).length || Object.keys(type.fields).some((k) => !Object.hasOwn(value, k))) throw Error('Invalid record');
            return Object.fromEntries(Object.entries(type.fields).map(([key, t]) => [key, encode(value[key], t, active, depth + 1, budget)]));
        }
        if (type.kind === 'linked_list') {
            const values = []; const seen = new Set();
            for (let node = value; node !== null; node = node.next) {
                if (!node || seen.has(node) || seen.size >= limits.maxElements) throw Error('Cyclic or invalid list');
                seen.add(node); values.push(encode(node.val, type.items, active, depth + 1, budget));
            }
            return values;
        }
        if (type.kind === 'binary_tree') {
            if (value === null) return [];
            const values = []; const queue = [value]; const seen = new Set(); let cursor = 0;
            while (cursor < queue.length) {
                const node = queue[cursor++];
                if (node === null) { values.push(null); continue; }
                if (!node || seen.has(node) || seen.size >= limits.maxElements) throw Error('Cyclic or invalid tree');
                seen.add(node); values.push(encode(node.val, type.items, active, depth + 1, budget)); queue.push(node.left, node.right);
            }
            while (values.length && values[values.length - 1] === null) values.pop();
            return values;
        }
        throw Error('Unsupported declared type');
    } finally { active.delete(value); }
}

const submission = require(path.join(base, 'submission.cjs'));
const input = fs.readFileSync(0);
if (input.byteLength > limits.maxBytes) throw Error('Input byte limit');
const data = JSON.parse(input.toString('utf8'));
function invoke(target, self, args) {
    const result = target.apply(self, args);
    if (result && typeof result.then === 'function') throw Error('Async submissions are not enabled');
    return result;
}
const envelope = { protocol: 1 };
if (contract.mode === 'function') {
    const args = data.map((v, i) => decode(v, contract.parameters[i].type));
    const inv = contract.invocation;
    const self = inv.kind === 'function' ? submission : inv.static ? submission[inv.className] : new submission[inv.className]();
    const target = inv.kind === 'function' ? submission[inv.functionName] : self[inv.methodName];
    const result = invoke(target, self, args);
    const mutation = contract.mutation || { kind: 'none', arguments: [] };
    if (mutation.kind !== 'arguments') envelope.value = encode(result, contract.returns);
    if (mutation.kind !== 'none') envelope.arguments = mutation.arguments.map((i) => encode(args[i], contract.parameters[i].type));
} else {
    const methods = new Map(contract.methods.map((m) => [m.name, m]));
    const initial = data.arguments[0].map((v, i) => decode(v, contract.constructorParameters[i].type));
    const instance = new submission[contract.className](...initial); const values = [null];
    for (let i = 1; i < data.operations.length; i++) {
        const method = methods.get(data.operations[i]);
        if (!method) throw Error('Method outside contract');
        const args = data.arguments[i].map((v, j) => decode(v, method.parameters[j].type));
        values.push(encode(invoke(instance[method.name], instance, args), method.returns));
    }
    envelope.value = values;
}
function wire(value) {
    if (typeof value === 'number' && Object.is(value, -0)) return '-0.0';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(wire).join(',') + ']';
    return '{' + Object.keys(value).map((key) => JSON.stringify(key) + ':' + wire(value[key])).join(',') + '}';
}
const output = wire(envelope);
if (Buffer.byteLength(output) > limits.maxBytes) throw Error('Output byte limit');
fs.writeFileSync('result.json', output, { encoding: 'utf8', mode: 0o600 });
