'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const names = new Set(['runner.py', 'runner.cjs', 'codenavi.hpp', 'CN.java']);
// CJS keeps its source-relative path under Hydro's TypeScript-to-CJS register hook,
// and can also be imported by Node's native ESM TypeScript test runner.
exports.loadTemplate = function loadTemplate(name) {
    if (!names.has(name)) throw new Error('Unknown trusted harness template');
    return readFileSync(join(__dirname, '../templates', name), 'utf8');
};
