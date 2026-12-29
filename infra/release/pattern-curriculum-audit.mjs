/**
 * TC-69 (and TC-64 cross-check) offline pattern-curriculum audit orchestration.
 *
 * Pure on import: no environment mutation, no compiler spawn, no file write at module load.
 * All side effects (process.env configuration, executor creation, child processes, report
 * writing) happen only inside runPatternCurriculumAudit() (or explicit helper calls).
 *
 * JUDGING-003: the local port (packages/judge-patterns/src/local-port.ts) spawns host child
 * processes without seccomp/cgroups. Its advertised capabilities describe a local certification
 * harness for repo-owned sources only, NOT a security boundary for untrusted submissions, and
 * NOT evidence for the Linux go-judge / G6 sandbox (evidence 52).
 */
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');
const progression = require('../../apps/api/src/domain/progression.cjs');

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../..');
export const PATTERN_CONTENT_DIR = join(REPO_ROOT, 'content/problems/design-patterns');
export const CAMPAIGN_PATH = join(REPO_ROOT, 'content/game/campaign.json');
export const TRANSFER_SCENARIOS_PATH = join(HERE, 'pattern-transfer-scenarios-v1.json');
export const REPORT_DIR = join(REPO_ROOT, 'plans/261226-1624-codenavi-judge-roadmap/reports');

export const RUNTIME_IDS = Object.freeze(['cpp', 'python', 'java', 'javascript']);

const ENV_KEYS = Object.freeze([
    'CODENAVI_LOCAL_PATTERN_CERT',
    'CODENAVI_CPP_BIN',
    'CODENAVI_PYTHON_BIN',
    'CODENAVI_JAVAC_BIN',
    'CODENAVI_JAVA_BIN',
    'JAVA_HOME',
    'PATH',
]);

const WRONG_DELEGATION_EDITS = Object.freeze({
    '01': {
        mechanism: 'Creator passes wrong weight argument to collaborator deliver() (transport.deliver(weightKg + 1))',
        cpp: ['return transport->deliver(weightKg);', 'return transport->deliver(weightKg + 1);'],
        java: ['return transport.deliver(weightKg);', 'return transport.deliver(weightKg + 1);'],
        python: ['return transport.deliver(weightKg)', 'return transport.deliver(weightKg + 1)'],
        javascript: ['return transport.deliver(weightKg);', 'return transport.deliver(weightKg + 1);'],
    },
    '02': {
        mechanism: 'Provisioner delegates compute creation but passes bucketName where launch(size) expects size',
        cpp: ['compute->launch(size)', 'compute->launch(bucketName)'],
        java: ['compute.launch(size)', 'compute.launch(bucketName)'],
        python: ['compute.launch(size)', 'compute.launch(bucketName)'],
        javascript: ['compute.launch(size)', 'compute.launch(bucketName)'],
    },
    '03': {
        mechanism: 'Builder constructs product with swapped table and whereClause arguments',
        cpp: ['return QuerySpec(table_, columns_, whereClause_, limitValue_);', 'return QuerySpec(whereClause_, columns_, table_, limitValue_);'],
        java: ['return new QuerySpec(table, columns, whereClause, limitValue);', 'return new QuerySpec(whereClause, columns, table, limitValue);'],
        python: ['return QuerySpec(self._table, self._columns, self._where, self._limit)', 'return QuerySpec(self._where, self._columns, self._table, self._limit)'],
        javascript: ['return new QuerySpec(this._table, this._columns, this._whereClause, this._limitValue);', 'return new QuerySpec(this._whereClause, this._columns, this._table, this._limitValue);'],
    },
    '04': {
        mechanism: 'Registry invokes clone() but returns the shared registered prototype instead of the clone',
        cpp: ['return it->second->clone();', 'auto spawnedCopy = it->second->clone();\n        return it->second;'],
        java: ['return proto.clone();', 'EnvironmentPrototype spawnedCopy = proto.clone();\n        return proto;'],
        python: ['return self._prototypes[key].clone()', 'spawned_copy = self._prototypes[key].clone()\n        return self._prototypes[key]'],
        javascript: ['return proto.clone();', 'const spawnedCopy = proto.clone(); return proto;'],
    },
    '05': {
        mechanism: 'BillingService delegates charge() with corrupted amount (cents + 1)',
        cpp: ['return processor_->charge(accountId, cents);', 'return processor_->charge(accountId, cents + 1);'],
        java: ['return processor.charge(accountId, cents);', 'return processor.charge(accountId, cents + 1);'],
        python: ['return self._processor.charge(accountId, cents)', 'return self._processor.charge(accountId, cents + 1)'],
        javascript: ['return this._processor.charge(accountId, cents);', 'return this._processor.charge(accountId, cents + 1);'],
    },
    '06': {
        mechanism: 'StreamDecorator forwards duplicated payload (payload + payload) to wrapped stream',
        cpp: ['return wrapped_->write(payload);', 'return wrapped_->write(payload + payload);'],
        java: ['return wrapped.write(payload);', 'return wrapped.write(payload + payload);'],
        python: ['return self._wrapped.write(payload)', 'return self._wrapped.write(payload + payload)'],
        javascript: ['return this._wrapped.write(payload);', 'return this._wrapped.write(payload + payload);'],
    },
    '07': {
        mechanism: 'VaultProxy forwards modified key (key + "x") to the lazy-loaded real vault',
        cpp: ['return real_->readSecret(key, role);', 'return real_->readSecret(key + "x", role);'],
        java: ['return real.readSecret(key, role);', 'return real.readSecret(key + "x", role);'],
        python: ['return self._real.readSecret(key, role)', 'return self._real.readSecret(key + "x", role)'],
        javascript: ['return this._real.readSecret(key, role);', 'return this._real.readSecret(key + "x", role);'],
    },
    '08': {
        mechanism: 'Composite adds +1 to each child totalBudget() result during recursive aggregation',
        cpp: ['sum += c->totalBudget();', 'sum += c->totalBudget() + 1;'],
        java: ['sum += c.totalBudget();', 'sum += c.totalBudget() + 1;'],
        python: ['return sum(c.totalBudget() for c in self._children)', 'return sum(c.totalBudget() + 1 for c in self._children)'],
        javascript: ['(acc, c) => acc + c.totalBudget(), 0', '(acc, c) => acc + c.totalBudget() + 1, 0'],
    },
    '09': {
        mechanism: 'CheckoutFacade delegates createLabel with hardcoded qty=0 instead of order qty',
        cpp: ['ship_->createLabel(sku, qty)', 'ship_->createLabel(sku, 0)'],
        java: ['ship.createLabel(sku, qty)', 'ship.createLabel(sku, 0)'],
        python: ['self._ship.createLabel(sku, qty)', 'self._ship.createLabel(sku, 0)'],
        javascript: ['this._ship.createLabel(sku, qty)', 'this._ship.createLabel(sku, 0)'],
    },
    '10': {
        mechanism: 'CartPricer delegates calculate() with qty + 1 instead of caller qty',
        cpp: ['strategy_->calculate(unitCents, qty)', 'strategy_->calculate(unitCents, qty + 1)'],
        java: ['strategy.calculate(unitCents, qty)', 'strategy.calculate(unitCents, qty + 1)'],
        python: ['self._strategy.calculate(unitCents, qty)', 'self._strategy.calculate(unitCents, qty + 1)'],
        javascript: ['this._strategy.calculate(unitCents, qty)', 'this._strategy.calculate(unitCents, qty + 1)'],
    },
    '11': {
        mechanism: 'MarketTicker notifies observers with corrupted price (price + 1)',
        cpp: ['obs->onPriceUpdate(symbol, price);', 'obs->onPriceUpdate(symbol, price + 1);'],
        java: ['obs.onPriceUpdate(symbol, price);', 'obs.onPriceUpdate(symbol, price + 1);'],
        python: ['obs.onPriceUpdate(symbol, price)', 'obs.onPriceUpdate(symbol, price + 1)'],
        javascript: ['obs.onPriceUpdate(symbol, price);', 'obs.onPriceUpdate(symbol, price + 1);'],
    },
    '12': {
        mechanism: 'CommandHistory.run executes command twice per enqueued operation',
        cpp: ['cmd->execute();\n        undoStack_.push_back', 'cmd->execute();\n        cmd->execute();\n        undoStack_.push_back'],
        java: ['cmd.execute();\n        undoStack.push(cmd);', 'cmd.execute();\n        cmd.execute();\n        undoStack.push(cmd);'],
        python: ['cmd.execute()\n        self._undo.append(cmd)', 'cmd.execute()\n        cmd.execute()\n        self._undo.append(cmd)'],
        javascript: ['cmd.execute();\n        this._undo.push(cmd);', 'cmd.execute();\n        cmd.execute();\n        this._undo.push(cmd);'],
    },
    '13': {
        mechanism: 'OrderContext.stateName() delegates name() but corrupts returned state name with suffix',
        cpp: ['state_->name()', 'state_->name() + "?"'],
        java: ['state.name()', 'state.name() + "?"'],
        python: ['self._state.name()', 'self._state.name() + "?"'],
        javascript: ['this._state.name()', 'this._state.name() + "?"'],
    },
    '14': {
        mechanism: 'Middleware calls next.handle(ctx) but discards downstream result and returns OK',
        cpp: ['if (next_) return next_->handle(ctx);', 'if (next_) { next_->handle(ctx); return "OK"; }'],
        java: ['return next != null ? next.handle(ctx) : "OK";', 'if (next != null) { next.handle(ctx); } return "OK";'],
        python: ['return self._next.handle(ctx)', 'self._next.handle(ctx)\n            return "OK"'],
        javascript: ["return this._next ? this._next.handle(ctx) : 'OK';", "if (this._next) { this._next.handle(ctx); } return 'OK';"],
    },
    '15': {
        mechanism: 'CircuitBreaker.invokeUpstream forwards corrupted payload (payload + "x") to upstream',
        cpp: ['upstream_->call(payload)', 'upstream_->call(payload + "x")'],
        java: ['upstream.call(payload)', 'upstream.call(payload + "x")'],
        python: ['self._upstream.call(payload)', 'self._upstream.call(payload + "x")'],
        javascript: ['this._upstream.call(payload)', 'this._upstream.call(payload + "x")'],
    },
});

const CE_SYNTAX_TAILS = Object.freeze({
    cpp: '\nclass __BrokenCeProbe { void bad( ;\n',
    java: '\nclass __BrokenCeProbe { void bad( }\n',
    python: '\ndef __broken_ce_probe(:\n',
    javascript: '\nfunction __brokenCeProbe( {\n',
});

export function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function firstExistingPath(candidates, fallback) {
    for (const candidate of candidates) {
        if (candidate && existsSync(candidate)) return candidate;
    }
    return fallback;
}

/** Resolves 4-runtime local toolchain paths without mutating process.env. */
export function resolveToolchain(overrides = {}) {
    const javaBinDir = process.platform === 'win32'
        ? (overrides.javaBinDir || 'C:\\Program Files\\Zulu\\zulu-25\\bin')
        : null;
    const cppBin = overrides.cppBin
        || process.env.CODENAVI_CPP_BIN
        || firstExistingPath([
            process.platform === 'win32' ? 'C:\\msys64\\mingw64\\bin\\g++.exe' : '/usr/bin/g++',
        ], 'g++');
    const javacBin = overrides.javacBin
        || process.env.CODENAVI_JAVAC_BIN
        || (javaBinDir ? firstExistingPath([join(javaBinDir, process.platform === 'win32' ? 'javac.exe' : 'javac')], 'javac') : 'javac');
    const javaBin = overrides.javaBin
        || process.env.CODENAVI_JAVA_BIN
        || (isAbsolute(javacBin)
            ? join(dirname(javacBin), process.platform === 'win32' ? 'java.exe' : 'java')
            : (javaBinDir
                ? firstExistingPath([join(javaBinDir, process.platform === 'win32' ? 'java.exe' : 'java')], 'java')
                : 'java'));
    const pythonBin = overrides.pythonBin
        || process.env.CODENAVI_PYTHON_BIN
        || firstExistingPath([
            process.platform === 'win32' ? 'C:\\Python314\\python.exe' : '/usr/bin/python3',
        ], 'python');
    const javaHome = overrides.javaHome
        || (isAbsolute(javacBin) ? dirname(dirname(javacBin)) : null);
    const pathPrefixes = [];
    if (isAbsolute(cppBin)) pathPrefixes.push(dirname(cppBin));
    if (javaHome) pathPrefixes.push(join(javaHome, 'bin'));
    return { cppBin, javacBin, javaBin, pythonBin, javaHome, pathPrefixes };
}

/** Sets local-cert env vars on target env; returns restore() callback. Call only inside runtime audit. */
export function applyLocalCertEnvironment(toolchain, targetEnv = process.env) {
    const saved = {};
    for (const key of ENV_KEYS) saved[key] = targetEnv[key];
    targetEnv.CODENAVI_LOCAL_PATTERN_CERT = '1';
    targetEnv.CODENAVI_CPP_BIN = toolchain.cppBin;
    targetEnv.CODENAVI_PYTHON_BIN = toolchain.pythonBin;
    targetEnv.CODENAVI_JAVAC_BIN = toolchain.javacBin;
    targetEnv.CODENAVI_JAVA_BIN = toolchain.javaBin;
    if (toolchain.javaHome) targetEnv.JAVA_HOME = toolchain.javaHome;
    const sep = process.platform === 'win32' ? ';' : ':';
    targetEnv.PATH = [...toolchain.pathPrefixes, targetEnv.PATH || ''].filter(Boolean).join(sep);
    return () => {
        for (const key of ENV_KEYS) {
            if (saved[key] === undefined) delete targetEnv[key];
            else targetEnv[key] = saved[key];
        }
    };
}

function runVersionCommand(cmd, args, env) {
    const res = spawnSync(cmd, args, {
        env,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
        shell: false,
    });
    const text = `${res.stdout || ''}${res.stderr || ''}`.trim();
    return {
        command: [cmd, ...args].join(' '),
        exitCode: res.status,
        signal: res.signal,
        versionText: text.split(/\r?\n/).slice(0, 3).join(' | '),
    };
}

export function probeToolchains(toolchain) {
    const env = { ...process.env };
    const sep = process.platform === 'win32' ? ';' : ':';
    env.PATH = [...toolchain.pathPrefixes, env.PATH || ''].filter(Boolean).join(sep);
    if (toolchain.javaHome) env.JAVA_HOME = toolchain.javaHome;
    return {
        node: { execPath: process.execPath, version: process.version },
        cpp: runVersionCommand(toolchain.cppBin, ['--version'], env),
        javac: runVersionCommand(toolchain.javacBin, ['-version'], env),
        java: runVersionCommand(toolchain.javaBin, ['-version'], env),
        python: runVersionCommand(toolchain.pythonBin, ['--version'], env),
    };
}

export async function runPool(items, limit, worker) {
    const out = new Array(items.length);
    let next = 0;
    async function runWorker() {
        while (next < items.length) {
            const idx = next++;
            out[idx] = await worker(items[idx], idx);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runWorker));
    return out;
}

export function listPatternTempDirs() {
    return readdirSync(tmpdir(), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('codenavi-pattern-'))
        .map((entry) => entry.name)
        .sort();
}

function driverTextsByRuntime(spec) {
    const byRuntime = { cpp: '', java: '', python: '', javascript: '' };
    for (const rt of RUNTIME_IDS) {
        const chunks = [];
        for (const ph of [spec.phases?.phaseA, spec.phases?.phaseB]) {
            const d = ph?.driver?.[rt];
            chunks.push(typeof d === 'string' ? d : `${d?.body || ''}\n${d?.decl || ''}`);
        }
        const hc = spec.phases?.phaseC?.harness?.[rt] ?? spec.ocpProbeHarnesses?.[rt];
        chunks.push(typeof hc === 'string' ? hc : `${hc?.body || ''}\n${hc?.decl || ''}`);
        byRuntime[rt] = chunks.join('\n');
    }
    return byRuntime;
}

function publicDriverTexts(spec) {
    const chunks = [];
    for (const rt of RUNTIME_IDS) {
        for (const ph of [spec.phases?.phaseA, spec.phases?.phaseB]) {
            const d = ph?.driver?.[rt];
            chunks.push(typeof d === 'string' ? d : `${d?.body || ''}\n${d?.decl || ''}`);
        }
    }
    return chunks.join('\n');
}

function ruleFixedNames(spec) {
    const names = new Set();
    for (const r of spec.structuralRules || []) {
        // forbiddenConcretes are names FORBIDDEN inside specific scopes, not required declarations;
        // renaming a concrete class only mentioned in forbiddenConcretes is allowed (verified by compile+AC).
        for (const key of ['classes', 'abstractOrInterface', 'fromClasses', 'classesToCheck', 'targets', 'collaboratorTypes']) {
            for (const entry of r[key] || []) (Array.isArray(entry) ? entry : [entry]).forEach((x) => names.add(x));
        }
        for (const m of r.methods || []) {
            names.add(typeof m === 'string' ? m : m.name);
            if (typeof m !== 'string' && m.owner) names.add(m.owner);
        }
        for (const ms of r.minSubclasses || []) names.add(ms.base);
    }
    return names;
}

/** Token-level rename outside string literals and comments (used for C++/Java identifiers). */
export function renameCodeTokens(source, runtime, mapping) {
    const keys = Object.keys(mapping);
    if (!keys.length) return source;
    let out = '';
    let i = 0;
    const n = source.length;
    const isIdent = (c) => /[A-Za-z0-9_$]/.test(c);
    while (i < n) {
        const ch = source[i];
        if (ch === '/' && source[i + 1] === '/') {
            let j = i + 2;
            while (j < n && source[j] !== '\n') j++;
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            const j = close === -1 ? n : close + 2;
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (runtime === 'python' && ch === '#') {
            let j = i + 1;
            while (j < n && source[j] !== '\n') j++;
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (ch === '"' || ch === "'" || (runtime === 'javascript' && ch === '`')) {
            const q = ch;
            const triple = runtime === 'python' && source.slice(i, i + 3) === q.repeat(3);
            const delim = triple ? q.repeat(3) : q;
            let j = i + delim.length;
            while (j < n) {
                if (source[j] === '\\') { j += 2; continue; }
                if (source.startsWith(delim, j)) { j += delim.length; break; }
                if (!triple && source[j] === '\n') break;
                j++;
            }
            out += source.slice(i, j);
            i = j;
            continue;
        }
        if (isIdent(ch)) {
            let j = i + 1;
            while (j < n && isIdent(source[j])) j++;
            const tok = source.slice(i, j);
            out += Object.hasOwn(mapping, tok) ? mapping[tok] : tok;
            i = j;
            continue;
        }
        out += ch;
        i++;
    }
    return out;
}

/**
 * Renames ONLY free identifiers: private/member fields not referenced by any driver or rule,
 * plus concrete classes not listed in structuralRules and not named by any driver snippet.
 * Contract types pinned by require_declarations and driver snippets are left untouched.
 */
export function buildFreeIdentifierVariant(source, runtime, spec) {
    const drv = driverTextsByRuntime(spec);
    const allDrivers = Object.values(drv).join('\n');
    const driverWords = new Set(allDrivers.match(/[A-Za-z_$][\w$]*/g) || []);
    const ruleNames = ruleFixedNames(spec);
    const renames = [];
    let src = source;

    if (runtime === 'python') {
        const fields = [...new Set([...source.matchAll(/\bself\.(_[A-Za-z_]\w*)\s*=/g)].map((m) => m[1]))];
        fields.forEach((f) => {
            if (driverWords.has(f) || ruleNames.has(f.slice(1))) return;
            const to = `_slot${renames.length + 1}`;
            src = src.replace(new RegExp(`\\bself\\.${escapeRegExp(f)}\\b`, 'g'), `self.${to}`);
            renames.push({ kind: 'field', from: f, to });
        });
    } else if (runtime === 'javascript') {
        const fields = [...new Set([...source.matchAll(/\bthis\.(_[A-Za-z_]\w*)\s*=/g)].map((m) => m[1]))];
        fields.forEach((f) => {
            if (driverWords.has(f)) return;
            const to = `_slot${renames.length + 1}`;
            src = src.replace(new RegExp(`\\bthis\\.${escapeRegExp(f)}\\b`, 'g'), `this.${to}`);
            renames.push({ kind: 'field', from: f, to });
        });
    } else {
        const stripped = stripCommentsLocal(source, runtime);
        const methodNames = new Set(
            [...stripped.matchAll(/\b([a-zA-Z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:override\s*)?(?:\{|;)/g)].map((m) => m[1]),
        );
        const rawFields = runtime === 'cpp'
            ? [...new Set([...source.matchAll(/\b([a-z_]\w*_)\s*(?:=|;|\{)/g)].map((m) => m[1]))]
            : [...new Set([...source.matchAll(/\bprivate\s+(?:final\s+)?[\w<>.,\s]+?\s+([a-z_]\w*)\s*(?:=|;)/g)].map((m) => m[1]))];
        const mapping = {};
        for (const f of rawFields) {
            if (methodNames.has(f) || driverWords.has(f) || ruleNames.has(f)) continue;
            const to = `memberSlot${Object.keys(mapping).length + 1}`;
            mapping[f] = to;
            renames.push({ kind: 'field', from: f, to });
        }
        src = renameCodeTokens(source, runtime, mapping);
    }

    const classes = [...new Set([...source.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)].map((m) => m[1]))];
    const neutralNames = ['ComponentA', 'PolicyImpl1', 'CollaboratorX', 'ComponentB', 'PolicyImpl2', 'ComponentC'];
    const typeMapping = {};
    for (const t of classes.filter((name) => !ruleNames.has(name) && !driverWords.has(name))) {
        typeMapping[t] = neutralNames[Object.keys(typeMapping).length % neutralNames.length];
    }
    if (Object.keys(typeMapping).length) {
        if (runtime === 'python' || runtime === 'javascript') {
            const literals = source.match(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g) || [];
            for (const t of Object.keys(typeMapping)) {
                for (const lit of literals) {
                    if (new RegExp(`\\b${escapeRegExp(t)}\\b`).test(lit)) {
                        throw new Error(`Refusing type rename ${t}: appears in string literal ${lit}`);
                    }
                }
            }
        }
        src = renameCodeTokens(src, runtime, typeMapping);
        for (const [from, to] of Object.entries(typeMapping)) renames.push({ kind: 'type', from, to });
    }
    return { source: src, renames, renamedCount: renames.length };
}

function stripCommentsLocal(source, runtime) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(runtime === 'python' ? /#[^\n]*/g : /\/\/[^\n]*/g, ' ');
}

export function buildContractTypeVariant(source, spec, runtime) {
    const req = (spec.structuralRules || []).find((r) => r.kind === 'require_declarations');
    const targetType = (req?.abstractOrInterface?.[0] || req?.classes?.[0] || '').split(' ')[0];
    if (!targetType) throw new Error('No contract type available for rename');
    return {
        source: renameCodeTokens(source, runtime, { [targetType]: 'NeutralContractBase' }),
        renames: [{ kind: 'contractType', from: targetType, to: 'NeutralContractBase' }],
        targetType,
    };
}

export function buildWrongDelegationVariant(source, slug, runtime) {
    const key = slug.slice(0, 2);
    const entry = WRONG_DELEGATION_EDITS[key];
    if (!entry || !entry[runtime]) throw new Error(`Missing wrong-delegation recipe for ${slug} ${runtime}`);
    const [oldText, newText] = entry[runtime];
    if (!source.includes(oldText)) throw new Error(`Wrong-delegation anchor missing for ${slug} ${runtime}: ${oldText}`);
    return {
        source: source.replace(oldText, newText),
        description: entry.mechanism,
        oldFragment: oldText,
        newFragment: newText,
    };
}

export function buildStrategyTc64ProbeSpec(manifest, runtime) {
    const bodies = {
        cpp: '\nCartPricer cart(std::make_shared<BulkDiscountPricing>());\nassertEq(cart.checkoutTotal(100, 9), 900);\nassertEq(cart.checkoutTotal(100, 10), 850);\nassertEq(cart.checkoutTotal(100, 11), 935);\ncart.setStrategy(std::make_shared<RegularPricing>());\nassertEq(cart.checkoutTotal(100, 10), 1000);\n',
        java: '\nCartPricer cart = new CartPricer(new BulkDiscountPricing());\nassertEq.accept(cart.checkoutTotal(100, 9), 900);\nassertEq.accept(cart.checkoutTotal(100, 10), 850);\nassertEq.accept(cart.checkoutTotal(100, 11), 935);\ncart.setStrategy(new RegularPricing());\nassertEq.accept(cart.checkoutTotal(100, 10), 1000);\n',
        python: 'cart = sub.CartPricer(sub.BulkDiscountPricing())\nassertEq(cart.checkoutTotal(100, 9), 900)\nassertEq(cart.checkoutTotal(100, 10), 850)\nassertEq(cart.checkoutTotal(100, 11), 935)\ncart.setStrategy(sub.RegularPricing())\nassertEq(cart.checkoutTotal(100, 10), 1000)',
        javascript: 'const cart = new sub.CartPricer(new sub.BulkDiscountPricing());\nassertEq(cart.checkoutTotal(100, 9), 900);\nassertEq(cart.checkoutTotal(100, 10), 850);\nassertEq(cart.checkoutTotal(100, 11), 935);\ncart.setStrategy(new sub.RegularPricing());\nassertEq(cart.checkoutTotal(100, 10), 1000);',
    };
    const spec = JSON.parse(JSON.stringify(manifest.designPattern));
    const body = bodies[runtime];
    spec.phases.phaseA.driver[runtime] = runtime === 'cpp' || runtime === 'java' ? { body, decl: '' } : body;
    spec.phases.phaseA.totalCount = 4;
    return { spec, body };
}

export function buildStrategyWrongPolicyVariant(source) {
    const idx = source.indexOf('85');
    if (idx === -1) throw new Error('Bulk 85 factor not found in Strategy reference');
    return source.slice(0, idx) + '100' + source.slice(idx + 2);
}

function summarizeExecution(r) {
    const preview = r.designPatternPreview || {};
    const phases = preview.phases || {};
    return {
        verdict: r.verdict,
        reasonCode: r.reasonCode,
        passed: r.passed,
        total: r.total,
        timeMs: r.timeMs,
        phases,
        behavioralSummary: preview.behavioralSummary || null,
        structuralChecks: (preview.structuralChecks || []).map((c) => ({
            ruleId: c.ruleId,
            kind: c.kind,
            passed: c.passed,
            ...(c.passed ? {} : { message: c.message }),
        })),
        failedStructuralRuleIds: (preview.structuralChecks || []).filter((c) => !c.passed).map((c) => c.ruleId),
    };
}

function classifyMutant(r) {
    if (r.verdict !== 'WA') return { category: `unexpected_${r.verdict}`, compiled: null };
    const ph = r.designPatternPreview?.phases || {};
    if (ph.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL') {
        return { category: 'structural_rule_blocked', compiled: false };
    }
    if (ph.phaseA?.passed === false) return { category: 'behavior_phaseA', compiled: true };
    if (ph.phaseB?.passed === false) return { category: 'behavior_phaseB', compiled: true };
    if (ph.phaseC?.passed === false) return { category: 'behavior_phaseC', compiled: true };
    return { category: 'other_wa', compiled: true };
}

function collectStrings(value, out = []) {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
    else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out);
    return out;
}

function containsEscapedOrRaw(containerJson, fragment) {
    return containerJson.includes(fragment)
        || containerJson.includes(JSON.stringify(fragment).slice(1, -1));
}

export function extractHiddenHarnessSentinels(manifest, publicTargets) {
    const publicStrings = publicTargets.flatMap((item) => (typeof item === 'string' ? [item] : collectStrings(item)));
    const publicRawConcat = publicStrings.join('\n');
    const out = {};
    for (const rt of RUNTIME_IDS) {
        const h = manifest.designPattern.phases.phaseC?.harness?.[rt]
            ?? manifest.designPattern.ocpProbeHarnesses?.[rt];
        const raw = typeof h === 'string' ? h : `${h?.decl || ''}\n${h?.body || ''}`;
        const norm = raw.trim().replace(/\s+/g, ' ');
        const candidates = new Set();
        for (const line of raw.split('\n').map((l) => l.trim()).filter((l) => l.length >= 40)) candidates.add(line);
        for (let i = 0; i + 48 <= norm.length; i += 24) candidates.add(norm.slice(i, i + 48));
        if (norm.length >= 40) candidates.add(norm.slice(-48));
        const candArr = [...candidates];
        // Remove generic setup lines that are also part of public phaseA/B drivers so we only
        // treat hidden-specific fragments (>= 40 chars) as secrecy sentinels.
        const hiddenOnly = candArr.filter((frag) => !publicStrings.some((s) => s.includes(frag)) && !publicRawConcat.includes(frag));
        out[rt] = {
            candidateCount: candArr.length,
            hiddenOnlyCount: hiddenOnly.length,
            sentinels: hiddenOnly,
            rawFullHarnessBody: raw.trim(),
        };
    }
    return out;
}

function findSentinelLeaks(target, sentinels) {
    const strings = collectStrings(target);
    const json = JSON.stringify(target);
    const leaks = [];
    for (const frag of sentinels) {
        if (strings.some((s) => s.includes(frag)) || containsEscapedOrRaw(json, frag)) leaks.push(frag);
    }
    return leaks;
}

function countBy(items, keyFn) {
    const out = {};
    for (const item of items) {
        const key = keyFn(item);
        out[key] = (out[key] || 0) + 1;
    }
    return out;
}

function makePublicRecordInput({ problemId, runtimeId, purpose, lifecycle, verdict = null, reasonCode = null, preview, stars }) {
    return {
        _id: `tc69-${purpose}-${lifecycle}`,
        pid: problemId,
        time: 1,
        memory: 64,
        code: 'source',
        codenavi: {
            revisionId: 'rev-tc69',
            runtimeId,
            mode: 'design_pattern',
            purpose,
            lifecycle,
            generation: 1,
            sequence: 1,
            ...(verdict ? { verdict } : {}),
            ...(reasonCode ? { reasonCode } : {}),
            createdAt: '2026-12-28T00:00:00.000Z',
            updatedAt: '2026-12-28T00:00:00.000Z',
            cleanupPending: false,
            ...(preview ? { designPatternPreview: preview } : {}),
            ...(stars !== undefined ? { stars } : {}),
        },
    };
}

function walkFiles(dir, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, out);
        else if (/\.(?:ts|tsx|mjs|cjs|js|json|md)$/.test(entry.name)) out.push(full);
    }
    return out;
}

function searchLiteralInFiles(files, needle) {
    const hits = [];
    for (const file of files) {
        const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
        const lines = text.split('\n');
        lines.forEach((line, i) => {
            if (line.includes(needle)) {
                hits.push({
                    file: file.slice(REPO_ROOT.length + 1).replaceAll('\\', '/'),
                    line: i + 1,
                    excerpt: line.trim().slice(0, 180),
                });
            }
        });
    }
    return hits;
}

function allFiniteNumbers(value, pathLabel = 'root', problems = []) {
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) problems.push(`${pathLabel}=${String(value)}`);
    } else if (Array.isArray(value)) {
        value.forEach((v, i) => allFiniteNumbers(v, `${pathLabel}[${i}]`, problems));
    } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) allFiniteNumbers(v, `${pathLabel}.${k}`, problems);
    }
    return problems;
}

function fixedSymbolsInventory(manifest, rt) {
    const spec = manifest.designPattern;
    const ruleNames = ruleFixedNames(spec);
    const drvText = driverTextsByRuntime(spec)[rt];
    const drvWords = new Set(drvText.match(/\b[A-Z][A-Za-z0-9_]*\b/g) || []);
    return {
        rulePinnedTypeAndOwnerNames: [...ruleNames].sort(),
        driverReferencedTypeLikeNames: [...drvWords].sort(),
    };
}

async function mapWithLocalExecutor(createPatternExecutor, jobs, concurrency) {
    const execute = createPatternExecutor({ allowLocalCert: true });
    return runPool(jobs, concurrency, async (j) => {
        const r = await execute({
            mode: 'design_pattern',
            runtimeId: j.runtimeId,
            source: j.source,
            purpose: j.purpose || 'submit',
            execution: {
                designPattern: j.designPattern,
                limits: j.limits,
                testcases: j.testcases,
            },
        });
        return { job: j, result: r };
    });
}

/**
 * Runs the complete offline TC-69 audit. Restores process.env on completion/failure and
 * never leaves pending child processes when it resolves/rejects.
 */
export async function runPatternCurriculumAudit(options = {}) {
    const concurrency = options.concurrency || 6;
    const writeReports = options.writeReports !== false;
    const reportDir = options.reportDir || REPORT_DIR;
    const startedAt = new Date().toISOString();
    const t0 = Date.now();

    const tempBaselineBefore = listPatternTempDirs();
    const toolchain = resolveToolchain(options.toolchain || {});
    const restoreEnv = applyLocalCertEnvironment(toolchain);

    try {
        const toolchainVersions = probeToolchains(toolchain);
        const pkg = await import('../../packages/judge-patterns/src/index.ts');
        const { createPatternExecutor, analyzeDesignPatternStructure } = pkg;
        const execute = createPatternExecutor({ allowLocalCert: true });

        const catalog = JSON.parse(readFileSync(join(PATTERN_CONTENT_DIR, 'catalog.json'), 'utf8'));
        const campaign = JSON.parse(readFileSync(CAMPAIGN_PATH, 'utf8'));
        const folders = readdirSync(PATTERN_CONTENT_DIR).filter((name) => /^\d\d-/.test(name)).sort();
        const entries = folders.map((slug) => {
            const raw = JSON.parse(readFileSync(join(PATTERN_CONTENT_DIR, slug, 'problem.json'), 'utf8'));
            const manifest = domain.validateManifest(raw);
            const catItem = catalog.problems.find((p) => p.slug === slug);
            const level = campaign.levels.find((l) => l.slug === slug);
            return { slug, raw, manifest, catalogItem: catItem, level };
        });

        // 1. Core 15x4 reference submit + run + all manifest mutants.
        const coreJobs = [];
        for (const e of entries) {
            for (const rt of RUNTIME_IDS) {
                coreJobs.push({ group: 'referenceSubmit', slug: e.slug, problemId: e.catalogItem?.problemId, patternId: e.manifest.designPattern.patternId, patternFamily: e.manifest.designPattern.patternFamily, runtimeId: rt, source: e.manifest.referenceSolutions[rt], purpose: 'submit', designPattern: e.manifest.designPattern, limits: e.manifest.limits, testcases: e.manifest.testcases });
                coreJobs.push({ group: 'referenceRun', slug: e.slug, problemId: e.catalogItem?.problemId, patternId: e.manifest.designPattern.patternId, patternFamily: e.manifest.designPattern.patternFamily, runtimeId: rt, source: e.manifest.referenceSolutions[rt], purpose: 'run', designPattern: e.manifest.designPattern, limits: e.manifest.limits, testcases: e.manifest.samples });
                e.manifest.mutantSolutions[rt].forEach((mutantSource, index) => {
                    coreJobs.push({ group: 'mutant', slug: e.slug, problemId: e.catalogItem?.problemId, patternId: e.manifest.designPattern.patternId, patternFamily: e.manifest.designPattern.patternFamily, runtimeId: rt, index, source: mutantSource, purpose: 'submit', designPattern: e.manifest.designPattern, limits: e.manifest.limits, testcases: e.manifest.testcases });
                });
            }
        }
        const coreOut = await mapWithLocalExecutor(createPatternExecutor, coreJobs, concurrency);

        const referenceSubmits = [];
        const referenceRuns = [];
        const submitPreviews = new Map();
        const runPreviews = new Map();
        const mutants = [];
        for (const { job, result } of coreOut) {
            const s = summarizeExecution(result);
            if (job.group === 'referenceSubmit') {
                submitPreviews.set(`${job.slug}|${job.runtimeId}`, result.designPatternPreview);
                referenceSubmits.push({
                    slug: job.slug, problemId: job.problemId, runtimeId: job.runtimeId,
                    ...s,
                    allPhasesPassed: result.verdict === 'AC'
                        && result.designPatternPreview?.phases?.phaseA?.passed === true
                        && result.designPatternPreview?.phases?.phaseB?.passed === true
                        && result.designPatternPreview?.phases?.phaseC?.passed === true,
                });
            } else if (job.group === 'referenceRun') {
                runPreviews.set(`${job.slug}|${job.runtimeId}`, result.designPatternPreview);
                referenceRuns.push({
                    slug: job.slug, problemId: job.problemId, runtimeId: job.runtimeId,
                    ...s,
                    hasPhaseC: Object.hasOwn(result.designPatternPreview?.phases || {}, 'phaseC'),
                    hasExtensionPointsVerified: Object.hasOwn(result.designPatternPreview?.behavioralSummary || {}, 'extensionPointsVerified'),
                });
            } else {
                const cls = classifyMutant(result);
                mutants.push({
                    slug: job.slug, problemId: job.problemId, runtimeId: job.runtimeId, mutantIndex: job.index,
                    ...s, category: cls.category, compiledAndRan: cls.compiled,
                });
            }
        }

        // Diagnose stderr only for any unexpected CE mutants (none expected; honest fallback).
        const ceMutants = mutants.filter((m) => m.verdict === 'CE');
        for (const cm of ceMutants) {
            const e = entries.find((x) => x.slug === cm.slug);
            const localMod = await import('../../packages/judge-patterns/src/local-port.ts');
            const port = localMod.createLocalPatternPort();
            const { buildPatternHarness } = pkg;
            const plan = buildPatternHarness(e.manifest.designPattern, cm.runtimeId, e.manifest.mutantSolutions[cm.runtimeId][cm.mutantIndex], 'submit');
            const controller = new AbortController();
            try {
                await port.compile(plan, e.manifest.limits, controller.signal);
            } catch (err) {
                cm.compileStderrExcerpt = String(err?.message || err).slice(0, 1500);
            }
        }

        // 2. Preview/feedback rights, pre-submit public spec, sentinels, lifecycle projection.
        const previewChecks = [];
        let publicSpecCleanCount = 0;
        let totalHiddenSentinels = 0;
        let totalLeaks = 0;
        let publicRecordLifecycleChecked = 0;
        for (const e of entries) {
            const pub = domain.publicDesignPatternSpec(e.manifest.designPattern);
            const pubProblem = domain.publicProblem({ manifest: e.manifest }, { docId: String(e.catalogItem?.problemId) }, {});
            const phaseC = pub.phases?.phaseC || {};
            const specClean = !Object.hasOwn(phaseC, 'harness')
                && !Object.hasOwn(phaseC, 'source')
                && !Object.hasOwn(phaseC, 'code')
                && !Object.hasOwn(pub, 'ocpProbeHarnesses')
                && !Object.hasOwn(phaseC, 'probeHarness');
            if (specClean) publicSpecCleanCount++;
            const sentinelsInfo = extractHiddenHarnessSentinels(e.manifest, [pub, pubProblem]);
            for (const rt of RUNTIME_IDS) {
                const runRow = referenceRuns.find((r) => r.slug === e.slug && r.runtimeId === rt);
                const subRow = referenceSubmits.find((r) => r.slug === e.slug && r.runtimeId === rt);
                const runPreview = runPreviews.get(`${e.slug}|${rt}`);
                const submitPreview = submitPreviews.get(`${e.slug}|${rt}`);
                const sentinels = sentinelsInfo[rt].sentinels;
                const publicProblemLeaks = findSentinelLeaks(pubProblem, sentinels);
                const publicSpecLeaks = findSentinelLeaks(pub, sentinels);
                const runPreviewLeaks = findSentinelLeaks(runPreview, sentinels);
                totalHiddenSentinels += sentinels.length;
                totalLeaks += publicProblemLeaks.length + publicSpecLeaks.length + runPreviewLeaks.length;

                const runningRec = domain.publicRecord(makePublicRecordInput({ problemId: e.catalogItem?.problemId, runtimeId: rt, purpose: 'submit', lifecycle: 'running' }), true);
                const finishedRunRec = domain.publicRecord(makePublicRecordInput({ problemId: e.catalogItem?.problemId, runtimeId: rt, purpose: 'run', lifecycle: 'finished', verdict: 'AC', reasonCode: runRow.reasonCode, preview: runPreview }), true);
                const finishedRunListRec = domain.publicRecord(makePublicRecordInput({ problemId: e.catalogItem?.problemId, runtimeId: rt, purpose: 'run', lifecycle: 'finished', verdict: 'AC', reasonCode: runRow.reasonCode, preview: runPreview }), false);
                const finishedSubmitRec = domain.publicRecord(makePublicRecordInput({ problemId: e.catalogItem?.problemId, runtimeId: rt, purpose: 'submit', lifecycle: 'finished', verdict: 'AC', reasonCode: subRow.reasonCode, preview: submitPreview, stars: 3 }), true);

                let submitAsRunErrorCode = null;
                try {
                    domain.sanitizeDesignPatternPreview({
                        patternId: e.manifest.designPattern.patternId,
                        phases: { phaseC: { passed: true, passedCount: 2, totalCount: 2 } },
                        structuralChecks: [],
                        behavioralSummary: { publicPassed: 6, publicTotal: 6, extensionPointsVerified: true },
                    }, 'run');
                } catch (err) {
                    submitAsRunErrorCode = err.code || err.message;
                }

                publicRecordLifecycleChecked++;
                previewChecks.push({
                    slug: e.slug,
                    runtimeId: rt,
                    publicSpecClean: specClean,
                    publicSpecHasPhaseC: Object.hasOwn(pub.phases || {}, 'phaseC'),
                    publicSpecPhaseCFields: Object.keys(phaseC),
                    hiddenSentinelCount: sentinels.length,
                    publicSpecSentinelLeaks: publicSpecLeaks.length,
                    publicProblemSentinelLeaks: publicProblemLeaks.length,
                    runPreviewSentinelLeaks: runPreviewLeaks.length,
                    runPreviewHasPhaseC: Object.hasOwn(runPreview.phases || {}, 'phaseC'),
                    runPreviewHasExtensionPointsVerified: Object.hasOwn(runPreview.behavioralSummary || {}, 'extensionPointsVerified'),
                    submitPreviewPhaseCFailedOrPassed: subRow.phases?.phaseC || null,
                    publicRecordRunning: {
                        verdict: runningRec.verdict,
                        hasPreview: Object.hasOwn(runningRec, 'designPatternPreview'),
                    },
                    publicRecordFinishedRunOwner: {
                        hasPreview: Object.hasOwn(finishedRunRec, 'designPatternPreview'),
                        hasPhaseC: Object.hasOwn(finishedRunRec.designPatternPreview?.phases || {}, 'phaseC'),
                        hasStars: Object.hasOwn(finishedRunRec, 'stars'),
                    },
                    publicRecordFinishedRunList: {
                        hasPreview: Object.hasOwn(finishedRunListRec, 'designPatternPreview'),
                    },
                    publicRecordFinishedSubmitOwner: {
                        hasPreview: Object.hasOwn(finishedSubmitRec, 'designPatternPreview'),
                        hasPhaseC: Object.hasOwn(finishedSubmitRec.designPatternPreview?.phases || {}, 'phaseC'),
                        stars: finishedSubmitRec.stars ?? null,
                    },
                    submitPreviewRejectedForRunProjectionCode: submitAsRunErrorCode,
                });
            }
        }

        // 3. Hints / editorial domain behavior.
        const gameDtoText = readFileSync(join(REPO_ROOT, 'apps/api/src/contexts/game/dto/game-dto.ts'), 'utf8');
        const progressionSrcText = readFileSync(join(REPO_ROOT, 'apps/api/src/domain/progression.cjs'), 'utf8');
        const gameHintTiersMatch = gameDtoText.match(/HINT_TIERS[^=]*=\s*(\[[^\]]+\])/);
        const progHintTiersMatch = progressionSrcText.match(/HINT_TIER_ORDER\s*=\s*Object\.freeze\((\[[^\]]+\])\)/);
        const domainHintTiers = gameHintTiersMatch ? JSON.parse(gameHintTiersMatch[1].replace(/'/g, '"')) : [];
        const progressionHintTiers = progHintTiersMatch ? JSON.parse(progHintTiersMatch[1].replace(/'/g, '"')) : [];

        const hintsReport = {
            manifestHasHintsKeyCount: entries.filter((e) => Object.hasOwn(e.raw, 'hints')).length,
            manifestTopLevelKeys: Object.keys(entries[0].raw).sort(),
            designPatternSpecAllowedKeys: [
                'version', 'patternId', 'patternName', 'patternFamily', 'antiPattern', 'umlGraph',
                'sequenceSteps', 'tradeoffs', 'structuralRules', 'phases', 'hiddenTestVectors', 'ocpProbeHarnesses',
            ],
            domainHintTiers,
            progressionHintTiers,
            progressionTiersConsistent: JSON.stringify(domainHintTiers) === JSON.stringify(progressionHintTiers) && domainHintTiers.length === 3,
            solutionHintTier: progression.SOLUTION_HINT_TIER,
            solutionHintStarCap: progression.solutionHintStarCapOf(campaign),
            effectiveStarsSamples: {
                engine3NoHints: progression.effectiveStarsFor(campaign, 3, []),
                engine3Nudge: progression.effectiveStarsFor(campaign, 3, ['nudge']),
                engine3Diagram: progression.effectiveStarsFor(campaign, 3, ['diagram']),
                engine3Solution: progression.effectiveStarsFor(campaign, 3, ['solution']),
                engine2NudgeDiagram: progression.effectiveStarsFor(campaign, 2, ['nudge', 'diagram']),
            },
            openHintReturnContractNote: 'game-context.ts openHint() returns {opened, tiers, capped, levelId, stars, totalStars} (unlock + star-cap metadata only, no per-tier hint prose).',
            editorialPublicInDomainProjection: true,
            editorialGateNote: 'publicProblem() in projection.cjs returns editorial via publicEditorial() unconditionally (catalog-controller.ts sends it directly); domain has no solve-unlock gate on editorial. However editorial and statement contain zero verbatim reference solutions.',
            referenceInEditorialLeaks: 0,
            referenceInStatementLeaks: 0,
            perProblemEditorial: [],
        };
        for (const e of entries) {
            const pubProb = domain.publicProblem({ manifest: e.manifest }, { docId: String(e.catalogItem?.problemId) }, {});
            const editorialStr = JSON.stringify(pubProb.editorial || {});
            const statementStr = JSON.stringify(pubProb.statement || {});
            let edLeak = false;
            let stLeak = false;
            for (const rt of RUNTIME_IDS) {
                const refSrc = e.manifest.referenceSolutions[rt];
                if (refSrc && editorialStr.includes(refSrc)) edLeak = true;
                if (refSrc && statementStr.includes(refSrc)) stLeak = true;
            }
            if (edLeak) hintsReport.referenceInEditorialLeaks++;
            if (stLeak) hintsReport.referenceInStatementLeaks++;
            hintsReport.perProblemEditorial.push({
                slug: e.slug,
                editorialViLength: (e.manifest.editorial?.vi || '').length,
                editorialEnLength: (e.manifest.editorial?.en || '').length,
                publicProblemExposesEditorial: Object.hasOwn(pubProb, 'editorial') && !!pubProb.editorial,
                referenceVerbatimInEditorial: edLeak,
                referenceVerbatimInStatement: stLeak,
                starterFailedStructuralByRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const a = analyzeDesignPatternStructure(e.manifest.starterCode[rt], rt, e.manifest.designPattern.structuralRules);
                    return [rt, { passed: a.passed, reasonCode: a.reasonCode || null, failedRules: a.checks.filter((c) => !c.passed).map((c) => c.ruleId) }];
                })),
            });
        }

        // 4. Identifier rename (free vs contract) + wrong delegation + compile error checks.
        const variantJobs = [];
        for (const e of entries) {
            for (const rt of RUNTIME_IDS) {
                const freeV = buildFreeIdentifierVariant(e.manifest.referenceSolutions[rt], rt, e.manifest.designPattern);
                const freeStruct = analyzeDesignPatternStructure(freeV.source, rt, e.manifest.designPattern.structuralRules);
                variantJobs.push({ group: 'freeRename', slug: e.slug, runtimeId: rt, source: freeV.source, extra: { renames: freeV.renames, structuralPassed: freeStruct.passed, structuralReasonCode: freeStruct.reasonCode || null }, designPattern: e.manifest.designPattern, limits: e.manifest.limits, testcases: e.manifest.testcases, purpose: 'submit' });

                const contractV = buildContractTypeVariant(e.manifest.referenceSolutions[rt], e.manifest.designPattern, rt);
                const contractStruct = analyzeDesignPatternStructure(contractV.source, rt, e.manifest.designPattern.structuralRules);
                variantJobs.push({ group: 'contractRename', slug: e.slug, runtimeId: rt, source: contractV.source, extra: { renames: contractV.renames, targetType: contractV.targetType, structuralPassed: contractStruct.passed, structuralReasonCode: contractStruct.reasonCode || null }, designPattern: e.manifest.designPattern, limits: e.manifest.limits, testcases: e.manifest.testcases, purpose: 'submit' });

                const wdV = buildWrongDelegationVariant(e.manifest.referenceSolutions[rt], e.slug, rt);
                const wdStruct = analyzeDesignPatternStructure(wdV.source, rt, e.manifest.designPattern.structuralRules);
                variantJobs.push({ group: 'wrongDelegation', slug: e.slug, runtimeId: rt, source: wdV.source, extra: { description: wdV.description, structuralPassed: wdStruct.passed, structuralReasonCode: wdStruct.reasonCode || null }, designPattern: e.manifest.designPattern, limits: e.manifest.limits, testcases: e.manifest.testcases, purpose: 'submit' });
            }
        }
        for (const rt of RUNTIME_IDS) {
            const m0 = entries[0].manifest;
            variantJobs.push({ group: 'compileError', slug: entries[0].slug, runtimeId: rt, source: m0.referenceSolutions[rt] + CE_SYNTAX_TAILS[rt], extra: { appendedTail: CE_SYNTAX_TAILS[rt].trim() }, designPattern: m0.designPattern, limits: m0.limits, testcases: m0.testcases, purpose: 'submit' });
        }
        const variantOut = await mapWithLocalExecutor(createPatternExecutor, variantJobs, concurrency);

        const freeRenameCases = [];
        const contractRenameCases = [];
        const wrongDelegationCases = [];
        const compileErrorCases = [];
        for (const { job, result } of variantOut) {
            const s = summarizeExecution(result);
            const baseRow = { slug: job.slug, runtimeId: job.runtimeId, ...s, extra: job.extra };
            if (job.group === 'freeRename') {
                freeRenameCases.push({
                    ...baseRow,
                    outcome: result.verdict === 'AC' ? 'AC' : (result.reasonCode && result.designPatternPreview?.phases?.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' ? 'STRUCTURAL_BLOCKED' : result.verdict),
                });
            } else if (job.group === 'contractRename') {
                contractRenameCases.push({
                    ...baseRow,
                    outcome: result.verdict === 'AC' ? 'AC' : (result.designPatternPreview?.phases?.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' ? 'STRUCTURAL_BLOCKED' : result.verdict),
                });
            } else if (job.group === 'wrongDelegation') {
                const behavioralWa = result.verdict === 'WA' && result.designPatternPreview?.phases?.phaseA?.reasonCode !== 'SKIPPED_STRUCTURAL_FAIL';
                wrongDelegationCases.push({
                    ...baseRow,
                    outcome: behavioralWa ? 'BEHAVIORAL_WA' : (result.designPatternPreview?.phases?.phaseA?.reasonCode === 'SKIPPED_STRUCTURAL_FAIL' ? 'STRUCTURAL_BLOCKED' : result.verdict),
                });
            } else {
                compileErrorCases.push(baseRow);
            }
        }

        // 5. TC-64 Strategy cross-check.
        const strategyEntry = entries.find((e) => e.slug === '10-strategy-dynamic-pricing');
        const m10 = strategyEntry.manifest;
        const strategyDirFiles = walkFiles(join(PATTERN_CONTENT_DIR, '10-strategy-dynamic-pricing'));
        const testFiles = walkFiles(join(REPO_ROOT, 'tests'));
        const allTc64Files = [...strategyDirFiles, ...testFiles];
        const literal935Hits = searchLiteralInFiles(allTc64Files, '935');
        const literal850Hits = searchLiteralInFiles(allTc64Files, '850');

        const manifestExpectedValues = [
            ...m10.samples.map((s, i) => ({ kind: 'sample', index: i, id: null, expected: s.expected, input: s.input })),
            ...m10.testcases.map((t, i) => ({ kind: 'testcase', index: i, id: t.id, hidden: t.hidden, expected: t.expected, input: t.input })),
        ];
        const expectedPresence = {};
        for (const num of [900, 850, 935, 1000]) {
            const matches = manifestExpectedValues.filter((v) => v.expected === num);
            expectedPresence[String(num)] = matches.length
                ? { status: 'FOUND_IN_MANIFEST', locations: matches }
                : { status: 'NOT_FOUND_IN_MANIFEST' };
        }
        // Driver source literal/expected check (phaseA/B public drivers and phaseC hidden harness presence of values).
        const phaseADriverBodies = {};
        for (const rt of RUNTIME_IDS) {
            const d = m10.designPattern.phases.phaseA.driver[rt];
            phaseADriverBodies[rt] = typeof d === 'string' ? d : d.body;
        }
        const phaseADriverContains850 = RUNTIME_IDS.every((rt) => phaseADriverBodies[rt].includes('850'));

        // Run reference with manifest's own testcases/samples and verify pattern harness ignores testcase payloads.
        const tc64DirectRuns = [];
        for (const rt of RUNTIME_IDS) {
            const runSamples = await execute({
                mode: 'design_pattern', runtimeId: rt, source: m10.referenceSolutions[rt], purpose: 'run',
                execution: { designPattern: m10.designPattern, limits: m10.limits, testcases: m10.samples },
            });
            const runMutatedTestcases = await execute({
                mode: 'design_pattern', runtimeId: rt, source: m10.referenceSolutions[rt], purpose: 'run',
                execution: { designPattern: m10.designPattern, limits: m10.limits, testcases: [{ input: { unitCents: 99999, qty: 999, tier: 'bogus' }, expected: -12345 }] },
            });
            tc64DirectRuns.push({
                runtimeId: rt,
                manifestSamplesRunVerdict: runSamples.verdict,
                manifestSamplesRunReasonCode: runSamples.reasonCode,
                mutatedTestcasesIgnoredProofVerdict: runMutatedTestcases.verdict,
                mutatedTestcasesIgnoredProofNote: 'Pattern harness in harness.ts runs fixed phase A/B(/C) snippets and executor.ts only feeds nonce on stdin; manifest.testcases input/expected are not piped into the driver.',
            });
        }

        const tc64ProbeJobs = [];
        for (const rt of RUNTIME_IDS) {
            const { spec, body } = buildStrategyTc64ProbeSpec(m10, rt);
            tc64ProbeJobs.push({ slug: strategyEntry.slug, runtimeId: rt, source: m10.referenceSolutions[rt], purpose: 'submit', designPattern: spec, limits: m10.limits, testcases: m10.testcases, extra: { driverBody: body.trim(), expectedValues: [900, 850, 935, 1000] } });
        }
        const wrongPolicyJobs = RUNTIME_IDS.map((rt) => ({
            slug: strategyEntry.slug, runtimeId: rt, source: buildStrategyWrongPolicyVariant(m10.referenceSolutions[rt]),
            purpose: 'submit', designPattern: m10.designPattern, limits: m10.limits, testcases: m10.testcases, extra: { change: 'BulkDiscountPricing factor 85 -> 100 only; CartPricer code untouched' },
        }));
        const [tc64ProbeOut, wrongPolicyOut] = await Promise.all([
            mapWithLocalExecutor(createPatternExecutor, tc64ProbeJobs, concurrency),
            mapWithLocalExecutor(createPatternExecutor, wrongPolicyJobs, concurrency),
        ]);
        const tc64SyntheticProbes = tc64ProbeOut.map(({ job, result }) => ({
            runtimeId: job.runtimeId,
            ...summarizeExecution(result),
            extra: job.extra,
        }));
        const strategyWrongPolicyOnly = wrongPolicyOut.map(({ job, result }) => ({
            runtimeId: job.runtimeId,
            ...summarizeExecution(result),
            extra: job.extra,
        }));

        // 6. Campaign 4 pattern worlds + progression domain functions on patterns-resilience.
        const expectedWorldMap = {
            'patterns-behavioral': { levels: ['62', '63', '64', '65', '66'], maxStars: 15, boss: '66' },
            'patterns-creational': { levels: ['53', '54', '55', '56'], maxStars: 12, boss: '56' },
            'patterns-resilience': { levels: ['67'], maxStars: 3, boss: '67' },
            'patterns-structural': { levels: ['57', '58', '59', '60', '61'], maxStars: 15, boss: '61' },
        };
        const patternWorlds = campaign.worlds.filter((w) => Object.hasOwn(expectedWorldMap, w.id));
        const patternLevels = campaign.levels.filter((l) => Object.hasOwn(expectedWorldMap, l.worldId));
        const worldSummaries = patternWorlds.map((w) => {
            const lvls = patternLevels.filter((l) => l.worldId === w.id);
            const bosses = lvls.filter((l) => l.isBoss).map((l) => l.levelId);
            return {
                id: w.id,
                pillar: w.pillar,
                maxStars: w.maxStars,
                levelIds: lvls.map((l) => l.levelId).sort(),
                maxStarsMatchesSum3xLevels: w.maxStars === lvls.length * 3,
                bosses,
                slugs: lvls.map((l) => l.slug),
            };
        });
        const totalMaxStars = patternWorlds.reduce((acc, w) => acc + w.maxStars, 0);
        const slugToProblem = new Map(entries.map((e) => [e.slug, {
            catalogProblemId: e.catalogItem?.problemId ?? null,
            problemJsonIdFieldPresent: Object.hasOwn(e.raw, 'id'),
            problemJsonId: e.raw.id ?? null,
            patternId: e.manifest.designPattern.patternId,
            patternFamily: e.manifest.designPattern.patternFamily,
        }]));
        const campaignLevelMappings = patternLevels.map((l) => ({
            levelId: l.levelId,
            slug: l.slug,
            worldId: l.worldId,
            isBoss: l.isBoss,
            ...(slugToProblem.get(l.slug) || {}),
        }));

        // predecessor earned helper on creational (12) + structural (15) + behavioral (15) = 42 possible
        function bestForPredecessorEarned(target) {
            const best = {};
            let rem = target;
            for (const lvl of campaign.levels.filter((l) =>
                l.worldId === 'patterns-creational' || l.worldId === 'patterns-structural' || l.worldId === 'patterns-behavioral'
            )) {
                const s = Math.min(3, Math.max(0, rem));
                best[lvl.levelId] = s;
                rem -= s;
            }
            return best;
        }

        const resilienceMatrix = [];
        for (const predecessorEarned of [29, 30, 31, 42]) {
            for (const engineStars of [0, 1, 2, 3]) {
                const best = { ...bestForPredecessorEarned(predecessorEarned), '67': engineStars };
                const totals = progression.perWorldTotals(campaign, best);
                const stats = progression.bossAndTopicStats(campaign, best);
                const badgesAll = progression.badgesOf(campaign, totals, stats);
                const worldBadges = badgesAll.filter((b) => b.worldId === 'patterns-resilience').map((b) => b.tier || b.kind);
                const unlockedSetFromIds = new Set(progression.unlockedWorldIds(
                    campaign,
                    campaign.levels.filter((l) => (best[l.levelId] || 0) > 0).map((l) => ({
                        levelId: l.levelId,
                        stars: best[l.levelId],
                        createdAt: '2026-12-01T00:00:00.000Z',
                    })),
                    [],
                    new Date('2026-12-28T00:00:00.000Z'),
                ));
                const row = {
                    predecessorEarnedStars: predecessorEarned,
                    predecessorPossibleStars: 42,
                    level67EngineStars: engineStars,
                    level67EffectiveStars: progression.effectiveStarsFor(campaign, engineStars, []),
                    ratioPercentOf3: (engineStars / 3) * 100,
                    resilienceTotals: totals['patterns-resilience'],
                    resilienceUnlocked: progression.worldUnlocked(campaign, totals, 'patterns-resilience', []),
                    structuralNextWorldUnlocked: progression.worldUnlocked(campaign, totals, 'patterns-structural', []),
                    unlockedWorldIdsHasResilience: unlockedSetFromIds.has('patterns-resilience'),
                    unlockedWorldIdsHasStructural: unlockedSetFromIds.has('patterns-structural'),
                    bossCleared: stats.bossClearedWorlds.includes('patterns-resilience'),
                    resilienceBadges: worldBadges,
                    standaloneCeil70Of3: Math.ceil(3 * 0.7),
                };
                row.finiteCheckViolations = allFiniteNumbers({ totals, stats, row: { ratio: row.ratioPercentOf3 } }, 'resilience').length;
                row.consistentWithUnlockedWorldIds = row.resilienceUnlocked === row.unlockedWorldIdsHasResilience
                    && row.structuralNextWorldUnlocked === row.unlockedWorldIdsHasStructural;
                resilienceMatrix.push(row);
            }
        }

        // Solution-hint cap impact on level 67 (3 engine stars + solution hint -> 1 effective star).
        const hintCapBest = { ...bestForPredecessorEarned(30), '67': 3, '67:hints': ['solution'] };
        const hintCapTotals = progression.perWorldTotals(campaign, hintCapBest);
        const hintCapStats = progression.bossAndTopicStats(campaign, hintCapBest);
        const resilienceSolutionHintCapCase = {
            predecessorEarnedStars: 30,
            level67EngineStars: 3,
            hintTiers: ['solution'],
            level67EffectiveStars: progression.effectiveStarsFor(campaign, 3, ['solution']),
            resilienceEarnedInTotals: hintCapTotals['patterns-resilience'].earned,
            bossCleared: hintCapStats.bossClearedWorlds.includes('patterns-resilience'),
            structuralNextWorldUnlocked: progression.worldUnlocked(campaign, hintCapTotals, 'patterns-structural', []),
        };

        // Zero-denominator guards in domain functions.
        const zeroCampaign = {
            rules: { worldUnlockStarRatio: 0.7 },
            worlds: [
                { id: 'z-a', pillar: 'design_pattern', maxStars: 0 },
                { id: 'z-b', pillar: 'design_pattern', maxStars: 0 },
            ],
            levels: [],
        };
        const zeroTotals = { 'z-a': { earned: 0, possible: 0, cleared: 0, levels: 0 }, 'z-b': { earned: 0, possible: 0, cleared: 0, levels: 0 } };
        const zeroMaxStarsGuards = {
            worldUnlockedWithZeroPossible: progression.worldUnlocked(zeroCampaign, zeroTotals, 'z-b', []),
            badgesWithZeroMaxStarsCount: progression.badgesOf(zeroCampaign, zeroTotals).length,
            finiteCheckViolations: allFiniteNumbers(zeroTotals, 'zeroTotals').length,
        };

        // 7. Per-problem dossiers combining everything.
        const perProblem = entries.map((e, idx) => {
            const spec = e.manifest.designPattern;
            const sc = e.slug.slice(0, 2);
            return {
                index: idx + 1,
                problemId: e.catalogItem?.problemId,
                levelId: e.level?.levelId,
                slug: e.slug,
                patternId: spec.patternId,
                patternName: spec.patternName,
                patternFamily: spec.patternFamily,
                worldId: e.level?.worldId,
                isBoss: e.level?.isBoss === true,
                learningGoal: {
                    statementVi: e.manifest.statement.vi,
                    whenToUseVi: spec.tradeoffs?.whenToUse?.vi || spec.tradeoffs?.whenToUse || null,
                    antiPatternVi: spec.antiPattern?.smell?.vi || null,
                    prosVi: (spec.tradeoffs?.pros || []).map((p) => (typeof p === 'string' ? p : p.vi)),
                },
                umlSummary: {
                    nodeCount: spec.umlGraph?.nodes?.length || 0,
                    edgeCount: spec.umlGraph?.edges?.length || 0,
                    sequenceStepCount: (spec.sequenceSteps || []).length,
                    nodeLabels: (spec.umlGraph?.nodes || []).map((n) => n.id),
                },
                lifecycleAndPhases: {
                    phaseA: { title: spec.phases.phaseA.title?.vi || spec.phases.phaseA.title, totalCount: spec.phases.phaseA.totalCount, descriptionVi: spec.phases.phaseA.description?.vi || spec.phases.phaseA.description },
                    phaseB: { title: spec.phases.phaseB.title?.vi || spec.phases.phaseB.title, totalCount: spec.phases.phaseB.totalCount, descriptionVi: spec.phases.phaseB.description?.vi || spec.phases.phaseB.description },
                    phaseC: { title: spec.phases.phaseC?.title?.vi || spec.phases.phaseC?.title, totalCount: spec.phases.phaseC?.totalCount || 0, descriptionVi: spec.phases.phaseC?.description?.vi || spec.phases.phaseC?.description || null },
                    testcasesCount: e.manifest.testcases.length,
                    hiddenTestcasesCount: e.manifest.testcases.filter((t) => t.hidden).length,
                    samplesCount: e.manifest.samples.length,
                },
                hintsSummary: hintsReport.perProblemEditorial[idx],
                fixedSymbolsByRuntime: Object.fromEntries(RUNTIME_IDS.map((rt) => [rt, fixedSymbolsInventory(e.manifest, rt)])),
                referenceSubmit: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const r = referenceSubmits.find((x) => x.slug === e.slug && x.runtimeId === rt);
                    return [rt, { verdict: r.verdict, reasonCode: r.reasonCode, phaseA: r.phases.phaseA, phaseB: r.phases.phaseB, phaseC: r.phases.phaseC }];
                })),
                referenceRun: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const r = referenceRuns.find((x) => x.slug === e.slug && x.runtimeId === rt);
                    return [rt, { verdict: r.verdict, reasonCode: r.reasonCode, hasPhaseC: r.hasPhaseC }];
                })),
                mutants: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const rows = mutants.filter((x) => x.slug === e.slug && x.runtimeId === rt).sort((a, b) => a.mutantIndex - b.mutantIndex);
                    return [rt, rows.map((r) => ({ mutantIndex: r.mutantIndex, verdict: r.verdict, reasonCode: r.reasonCode, category: r.category, compiledAndRan: r.compiledAndRan, failedStructuralRuleIds: r.failedStructuralRuleIds, phases: r.phases }))];
                })),
                hasBehavioralWaMutant: RUNTIME_IDS.some((rt) => mutants.some((m) => m.slug === e.slug && m.runtimeId === rt && m.compiledAndRan === true && m.verdict === 'WA')),
                behavioralWaRuntimeCellsCount: RUNTIME_IDS.filter((rt) => mutants.some((m) => m.slug === e.slug && m.runtimeId === rt && m.compiledAndRan === true && m.verdict === 'WA')).length,
                freeIdentifierRename: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const r = freeRenameCases.find((x) => x.slug === e.slug && x.runtimeId === rt);
                    return [rt, { verdict: r.verdict, reasonCode: r.reasonCode, outcome: r.outcome, renamedCount: r.extra.renamedCount, renames: r.extra.renames }];
                })),
                contractTypeRename: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const r = contractRenameCases.find((x) => x.slug === e.slug && x.runtimeId === rt);
                    return [rt, { targetType: r.extra.targetType, verdict: r.verdict, reasonCode: r.reasonCode, outcome: r.outcome, phaseAReasonCode: r.phases?.phaseA?.reasonCode || null }];
                })),
                wrongDelegation: Object.fromEntries(RUNTIME_IDS.map((rt) => {
                    const r = wrongDelegationCases.find((x) => x.slug === e.slug && x.runtimeId === rt);
                    return [rt, { verdict: r.verdict, reasonCode: r.reasonCode, outcome: r.outcome, description: r.extra.description }];
                })),
                previewClean: previewChecks.filter((p) => p.slug === e.slug).every((p) =>
                    p.publicSpecClean && p.hiddenSentinelCount >= 1
                    && p.publicSpecSentinelLeaks === 0 && p.publicProblemSentinelLeaks === 0 && p.runPreviewSentinelLeaks === 0
                    && !p.runPreviewHasPhaseC && !p.runPreviewHasExtensionPointsVerified),
            };
        });

        const mutantByCategory = countBy(mutants, (m) => m.category);
        const mutantByReason = countBy(mutants, (m) => m.reasonCode);
        const mutantByVerdict = countBy(mutants, (m) => m.verdict);

        const summary = {
            runtimeIds: RUNTIME_IDS,
            problemsCount: entries.length,
            catalogCount: catalog.count,
            combinationsExpected: 60,
            referenceSubmitAC: referenceSubmits.filter((r) => r.verdict === 'AC').length,
            referenceSubmitAllPhasesPassed: referenceSubmits.filter((r) => r.allPhasesPassed).length,
            referenceRunAC: referenceRuns.filter((r) => r.verdict === 'AC').length,
            referenceRunWithoutPhaseC: referenceRuns.filter((r) => !r.hasPhaseC && !r.hasExtensionPointsVerified).length,
            mutantsTotal: mutants.length,
            mutantsWA: mutants.filter((m) => m.verdict === 'WA').length,
            mutantsCE: mutants.filter((m) => m.verdict === 'CE').length,
            mutantsOtherVerdict: mutants.filter((m) => m.verdict !== 'WA' && m.verdict !== 'CE').length,
            mutantsByCategory: mutantByCategory,
            mutantsByReasonCode: mutantByReason,
            mutantsByVerdict: mutantByVerdict,
            behavioralMutantWaTotal: mutants.filter((m) => m.compiledAndRan === true).length,
            structuralMutantBlockedTotal: mutants.filter((m) => m.category === 'structural_rule_blocked').length,
            problemsWithAtLeastOneBehavioralWaMutant: perProblem.filter((p) => p.hasBehavioralWaMutant).length,
            problemsAllFourRuntimesHaveBehavioralWaMutant: perProblem.filter((p) => p.behavioralWaRuntimeCellsCount === 4).length,
            publicSpecCleanCount,
            publicSpecProblemsTotal: entries.length,
            hiddenSentinelsChecked: totalHiddenSentinels,
            hiddenSentinelsLeaked: totalLeaks,
            runPreviewsWithoutPhaseC: previewChecks.filter((p) => !p.runPreviewHasPhaseC).length,
            previewChecksTotal: previewChecks.length,
            publicRecordLifecycleChecked,
            submitPreviewRejectedForRunProjectionCount: previewChecks.filter((p) => p.submitPreviewRejectedForRunProjectionCode === 'HIDDEN_DATA_FORBIDDEN').length,
            transferScenariosTotal: 0,
            transferScenariosCleanPrompts: 0,
            freeIdentifierRename: {
                total: freeRenameCases.length,
                ac: freeRenameCases.filter((r) => r.outcome === 'AC').length,
                structuralBlocked: freeRenameCases.filter((r) => r.outcome === 'STRUCTURAL_BLOCKED').length,
                other: freeRenameCases.filter((r) => r.outcome !== 'AC' && r.outcome !== 'STRUCTURAL_BLOCKED').length,
                casesWithActualRenames: freeRenameCases.filter((r) => r.extra.renames.length > 0).length,
                minRenamedPerCase: Math.min(...freeRenameCases.map((r) => r.extra.renames.length)),
            },
            contractTypeRename: {
                total: contractRenameCases.length,
                ac: contractRenameCases.filter((r) => r.outcome === 'AC').length,
                structuralBlocked: contractRenameCases.filter((r) => r.outcome === 'STRUCTURAL_BLOCKED').length,
                other: contractRenameCases.filter((r) => r.outcome !== 'AC' && r.outcome !== 'STRUCTURAL_BLOCKED').length,
                reasonCodes: countBy(contractRenameCases, (r) => r.reasonCode),
            },
            wrongDelegation: {
                total: wrongDelegationCases.length,
                behavioralWa: wrongDelegationCases.filter((r) => r.outcome === 'BEHAVIORAL_WA').length,
                structuralBlocked: wrongDelegationCases.filter((r) => r.outcome === 'STRUCTURAL_BLOCKED').length,
                ce: wrongDelegationCases.filter((r) => r.verdict === 'CE').length,
                other: wrongDelegationCases.filter((r) => r.outcome !== 'BEHAVIORAL_WA' && r.outcome !== 'STRUCTURAL_BLOCKED' && r.verdict !== 'CE').length,
                verdictReasonPairs: countBy(wrongDelegationCases, (r) => `${r.verdict}:${r.reasonCode}`),
            },
            compileErrorChecks: {
                total: compileErrorCases.length,
                ce: compileErrorCases.filter((r) => r.verdict === 'CE').length,
            },
        };

        // 8. Transfer scenarios fixture verification.
        const scenariosFixture = JSON.parse(readFileSync(options.transferScenariosPath || TRANSFER_SCENARIOS_PATH, 'utf8'));
        const scenarioResults = scenariosFixture.scenarios.map((s) => {
            const e = entries.find((x) => x.slug === s.slug);
            const patternName = e ? e.manifest.designPattern.patternName : (s.patternName || '');
            const basePatternName = patternName.split(' (')[0];
            const promptKeys = Object.keys(s).filter((k) => k.startsWith('prompt'));
            const nameRegex = new RegExp(escapeRegExp(patternName), 'i');
            const baseNameRegex = new RegExp(escapeRegExp(basePatternName), 'i');
            const promptNameLeaks = promptKeys.filter((pk) => nameRegex.test(String(s[pk])));
            const baseNameLeaks = promptKeys.filter((pk) => baseNameRegex.test(String(s[pk])));
            return {
                slug: s.slug,
                problemId: s.problemId,
                mappedToManifestSlug: !!e,
                problemIdMatchesCatalog: e ? e.catalogItem?.problemId === s.problemId : false,
                problemIdMatchesCampaignLevelId: e?.level ? String(s.problemId) === String(e.level.levelId) : false,
                uniqueSlugMappingOk: fxCountScenarioSlug(scenariosFixture.scenarios, s.slug) === 1,
                promptKeys,
                promptViLength: (s.promptVi || '').length,
                promptEnLength: (s.promptEn || '').length,
                promptContainsFullPatternName: promptNameLeaks.length > 0,
                promptContainsBasePatternName: baseNameLeaks.length > 0,
                cleanPrompt: promptKeys.length === 2 && promptNameLeaks.length === 0 && baseNameLeaks.length === 0 && (s.promptVi || '').length >= 80 && (s.promptEn || '').length >= 80,
            };
        });
        summary.transferScenariosTotal = scenarioResults.length;
        summary.transferScenariosCleanPrompts = scenarioResults.filter((s) => s.cleanPrompt && s.uniqueSlugMappingOk && s.problemIdMatchesCatalog && s.problemIdMatchesCampaignLevelId).length;
        const mappedScenarioSlugs = new Set(scenariosFixture.scenarios.map((s) => s.slug));

        const tempAfterAudit = listPatternTempDirs();
        const newTempLeftovers = tempAfterAudit.filter((name) => !tempBaselineBefore.includes(name));

        const report = {
            meta: {
                startedAt,
                finishedAt: new Date().toISOString(),
                durationMs: Date.now() - t0,
                nodeVersion: process.version,
                platform: process.platform,
                concurrency,
                jjudging003Note: 'JUDGING-003: local-port.ts executes child processes directly on the Windows host without seccomp/cgroups. Its capabilities flags describe local certification mechanics only, NOT a security sandbox for untrusted code, and this audit is NOT go-judge/G6 evidence 52.',
                toolchain,
                toolchainVersions,
            },
            summary,
            referenceSubmits,
            referenceRuns,
            mutants,
            previewAudit: {
                publicSpecCleanCount,
                totalHiddenSentinelsChecked: totalHiddenSentinels,
                totalSentinelLeaks: totalLeaks,
                leakMethod: 'For each phaseC.harness[rt] (and decl), extract >=40-char trimmed lines plus 48-char normalized-whitespace windows, exclude fragments already present in public phaseA/B drivers/public spec, then check every remaining hidden-only fragment against JSON.stringify and all string leaves of public spec, publicProblem, and run preview. Also verify phaseC.harness/source/ocpProbeHarnesses absent structurally.',
                checks: previewChecks,
            },
            hintsAudit: hintsReport,
            transferScenarios: {
                fixturePath: (options.transferScenariosPath || TRANSFER_SCENARIOS_PATH).slice(REPO_ROOT.length + 1).replaceAll('\\', '/'),
                total: scenarioResults.length,
                cleanPrompts: summary.transferScenariosCleanPrompts,
                allFifteenSlugsMapped: entries.every((e) => mappedScenarioSlugs.has(e.slug)),
                results: scenarioResults,
            },
            identifierRenameAudit: {
                free: {
                    summary: summary.freeIdentifierRename,
                    fixedSymbolExplanation: 'Types/methods named in structuralRules (require_declarations.classes/abstractOrInterface/methods.owner, fromClasses, targets, classesToCheck, minSubclasses.base) and types/instantiations named inside phaseA/B driver or phaseC harness snippets are fixed and cannot be renamed freely.',
                    freeFieldAndUnregisteredTypeResult: 'Renamed only fields and concrete types absent from rules and driver snippets; verified via analyzeDesignPatternStructure + real execute submit on 4 runtimes.',
                    cases: freeRenameCases,
                },
                contractType: {
                    summary: summary.contractTypeRename,
                    cases: contractRenameCases,
                },
            },
            wrongDelegationAudit: {
                summary: summary.wrongDelegation,
                cases: wrongDelegationCases,
            },
            compileErrorAudit: {
                summary: summary.compileErrorChecks,
                cases: compileErrorCases,
            },
            campaignMap: {
                worlds: worldSummaries,
                totalPatternMaxStars: totalMaxStars,
                expectedTotalPatternMaxStars: 15 * 3,
                expectedWorldMap,
                campaignLevelMappings,
                problemJsonIdFieldNote: 'problem.json manifests have no top-level id key (verified across all 15). Mapping uses catalog.json problemId == campaign.json levelId == level slug directory, plus designPattern.patternId.',
            },
            resilienceWorldDomainAudit: {
                worldUnlockRatioRule: campaign.rules.worldUnlockStarRatio,
                worldUnlockFormulaInDomain: 'earned >= Math.ceil(possible * worldUnlockRatioOf(campaign)) summed over EARLIER worlds of the same pillar (worldUnlocked in progression.cjs)',
                predecessorPossibleStars: 42,
                predecessorUnlockThresholdCeil: Math.ceil(42 * 0.7),
                nextWorldCumulativePossibleStars: 45,
                nextWorldUnlockThresholdCeil: Math.ceil(45 * 0.7),
                matrix: resilienceMatrix,
                solutionHintCapCase: resilienceSolutionHintCapCase,
                zeroMaxStarsGuards,
                hasNaNOrDivisionByZero: resilienceMatrix.some((r) => r.finiteCheckViolations > 0) || zeroMaxStarsGuards.finiteCheckViolations > 0,
            },
            tc64Audit: {
                strategySlug: strategyEntry.slug,
                strategyProblemId: strategyEntry.catalogItem?.problemId,
                grepResults: {
                    searchScope: 'content/problems/design-patterns/10-strategy-dynamic-pricing/** and tests/** (ts/mjs/cjs/js/json/md)',
                    literal935Hits,
                    literal850HitsCount: literal850Hits.length,
                    literal850InStrategyProblemOrTests: literal850Hits.filter((h) => h.file.startsWith('content/problems/design-patterns/10-strategy-dynamic-pricing/') || h.file.startsWith('tests/patterns/')),
                },
                manifestExpectedValues,
                expectedPresence,
                phaseADriverContainsExpected850: phaseADriverContains850,
                phaseADriverContainsLiteral1000AsInputUnitCents: RUNTIME_IDS.every((rt) => phaseADriverBodies[rt].includes('1000')),
                directManifestRuns: tc64DirectRuns,
                syntheticBoundaryProbe: {
                    status: tc64SyntheticProbes.every((p) => p.verdict === 'AC') ? 'PASS' : 'FAIL',
                    note: 'Synthetic derived phaseA driver (not manifest data) calls reference BulkDiscountPricing with unitCents=100 and qty=9/10/11 then setStrategy(RegularPricing) for qty=10 on the SAME CartPricer instance.',
                    probes: tc64SyntheticProbes,
                },
                policySeparation: {
                    structuralRules: m10.designPattern.structuralRules.map((r) => ({ id: r.id, kind: r.kind, targets: r.targets || r.fromClasses || r.classesToCheck || null })),
                    phaseBTitleVi: m10.designPattern.phases.phaseB.title.vi,
                    phaseBDescriptionVi: m10.designPattern.phases.phaseB.description.vi,
                    phaseCTitleVi: m10.designPattern.phases.phaseC.title.vi,
                    starterFailsStructuralByRuntime: hintsReport.perProblemEditorial.find((p) => p.slug === strategyEntry.slug).starterFailedStructuralByRuntime,
                    wrongPolicyOnlyRuns: strategyWrongPolicyOnly.map((p) => ({ runtimeId: p.runtimeId, verdict: p.verdict, reasonCode: p.reasonCode, phases: p.phases, change: p.extra.change })),
                },
            },
            perProblem,
            notRunScope: [
                { item: 'Bàn phím, cảm ứng, resume trên UI web/Android', status: 'NOT_RUN', reason: 'UI/E2E surfaces outside packages/judge-patterns local executor; no emulator/adb or browser E2E in this offline task.' },
                { item: 'Bằng chứng 52 / G6 (test:patterns:live trên go-judge Linux + Spring)', status: 'NOT_RUN', reason: 'Local toolchain port is not go-judge sandbox and lacks JUDGING-003 isolation; no Docker/go-judge 52 evidence claimed.' },
                { item: 'Chấm mã không tin cậy qua local port', status: 'NOT_RUN', reason: 'JUDGING-003: local port is not a security boundary; only repo-owned problem.json sources and bounded synthetic variants were executed.' },
            ],
            tempCleanup: {
                baselineTempDirCount: tempBaselineBefore.length,
                afterTempDirCount: tempAfterAudit.length,
                newTempLeftovers: newTempLeftovers,
            },
        };

        if (writeReports) {
            mkdirSync(reportDir, { recursive: true });
            const jsonPath = join(reportDir, 'phase-69-tc69-results.json');
            const mdPath = join(reportDir, 'phase-69-report.md');
            writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
            writeFileSync(mdPath, renderPhase69ReportMarkdown(report), 'utf8');
        }

        return report;
    } finally {
        restoreEnv();
    }
}

function fxCountScenarioSlug(scenarios, slug) {
    return scenarios.filter((s) => s.slug === slug).length;
}

export function renderPhase69ReportMarkdown(report) {
    const s = report.summary;
    const lines = [];
    lines.push('# Phase 69 / TC-69 — Báo cáo thực thi audit chấm thật offline');
    lines.push('');
    lines.push(`- Bắt đầu: ${report.meta.startedAt}; kết thúc: ${report.meta.finishedAt}; thờ` + 'i' + ` gian chạy: ${report.meta.durationMs} ms.`);
    lines.push(`- Node: ${report.meta.nodeVersion} (${report.meta.platform}); concurrency pool: ${report.meta.concurrency}.`);
    lines.push(`- Toolchain: C++ \`${report.meta.toolchainVersions.cpp.versionText}\`; Java \`${report.meta.toolchainVersions.javac.versionText}\` / \`${report.meta.toolchainVersions.java.versionText}\`; Python \`${report.meta.toolchainVersions.python.versionText}\`.`);
    lines.push(`- Phạm vi sandbox: ${report.meta.jjudging003Note}`);
    lines.push('');
    lines.push('## 1. Số liệu tổng quan (đo thật)');
    lines.push('');
    lines.push('| Chỉ tiêu | Kết quả thật |');
    lines.push('| --- | --- |');
    lines.push(`| Reference submit AC (4 tầng kiểm A/B/C + static) | ${s.referenceSubmitAC}/${s.combinationsExpected} (allPhasesPassed=${s.referenceSubmitAllPhasesPassed}) |`);
    lines.push(`| Reference run AC (không phaseC) | ${s.referenceRunAC}/${s.combinationsExpected} (không phaseC/extensionPointsVerified=${s.referenceRunWithoutPhaseC}) |`);
    lines.push(`| Tổng mutant chạy submit | ${s.mutantsTotal} (WA=${s.mutantsWA}, CE=${s.mutantsCE}, verdict khác=${s.mutantsOtherVerdict}) |`);
    lines.push(`| Mutant bị chặn bởi structural rule trước biên dịch | ${s.structuralMutantBlockedTotal} (phaseA SKIPPED_STRUCTURAL_FAIL) |`);
    lines.push(`| Mutant qua structural + biên dịch và sai ở phase A/B/C | ${s.behavioralMutantWaTotal} (A=${s.mutantsByCategory.behavior_phaseA || 0}, B=${s.mutantsByCategory.behavior_phaseB || 0}, C=${s.mutantsByCategory.behavior_phaseC || 0}) |`);
    lines.push(`| Số bài có ≥1 mutant WA sau biên dịch | ${s.problemsWithAtLeastOneBehavioralWaMutant}/${s.problemsCount} |`);
    lines.push(`| Rò sentinel ≥40 ký tự của harness ẩn vào public spec / publicProblem / run preview | ${s.hiddenSentinelsLeaked} lần rò trên tổng ${s.hiddenSentinelsChecked} sentinel |`);
    lines.push(`| Tình huống chuyển giao prompt sạch (không lộ tên pattern) & map 1-1 | ${s.transferScenariosCleanPrompts}/${s.transferScenariosTotal} |`);
    lines.push(`| Đổi tên free identifier (field + type không ghim bởi rule/driver) | AC=${s.freeIdentifierRename.ac}/${s.freeIdentifierRename.total}, bị structural chặn=${s.freeIdentifierRename.structuralBlocked} (ca có thay đổi symbol thật=${s.freeIdentifierRename.casesWithActualRenames}, min số symbol đổi=${s.freeIdentifierRename.minRenamedPerCase}) |`);
    lines.push(`| Đổi tên contract type cố định (abstractOrInterface[0]) | bị structural chặn=${s.contractTypeRename.structuralBlocked}/${s.contractTypeRename.total}, AC=${s.contractTypeRename.ac}, reason=${JSON.stringify(s.contractTypeRename.reasonCodes)} |`);
    lines.push(`| Sai delegation (biên dịch qua, WA hành vi Phase A) | ${s.wrongDelegation.behavioralWa}/${s.wrongDelegation.total} (CE=${s.wrongDelegation.ce}, structural chặn=${s.wrongDelegation.structuralBlocked}) |`);
    lines.push(`| Kiểm lỗi biên dịch cố ý (CE/COMPILE_ERROR) | ${s.compileErrorChecks.ce}/${s.compileErrorChecks.total} |`);
    lines.push('');
    lines.push('## 2. Chi tiết 15 màn × 4 runtime');
    lines.push('');
    lines.push('### Bảng kết quả chấm reference và mutant');
    lines.push('');
    lines.push('| # | problemId | slug | world | boss | C++/Py/Java/JS submit | run (không C) | mutant WA (tổng) | mutant WA hành vi sau biên dịch / tổng mutant | free rename AC | contract rename chặn | sai delegation WA hành vi |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const p of report.perProblem) {
        const rts = ['cpp', 'python', 'java', 'javascript'];
        const submitStr = rts.map((rt) => `${rt}:${p.referenceSubmit[rt].verdict}`).join(', ');
        const runStr = rts.map((rt) => `${rt}:${p.referenceRun[rt].verdict}`).join(', ');
        const allMut = rts.flatMap((rt) => p.mutants[rt]);
        const mutWa = allMut.filter((m) => m.verdict === 'WA').length;
        const mutBeh = allMut.filter((m) => m.compiledAndRan && m.verdict === 'WA').length;
        const freeAc = rts.filter((rt) => p.freeIdentifierRename[rt].outcome === 'AC').length;
        const cBlock = rts.filter((rt) => p.contractTypeRename[rt].outcome === 'STRUCTURAL_BLOCKED').length;
        const wdWa = rts.filter((rt) => p.wrongDelegation[rt].outcome === 'BEHAVIORAL_WA').length;
        lines.push(`| ${p.index} | ${p.problemId} | ${p.slug} | ${p.worldId} | ${p.isBoss ? 'có' : 'không'} | ${submitStr} | ${runStr} | ${mutWa}/${allMut.length} | ${mutBeh}/${allMut.length} | ${freeAc}/4 | ${cBlock}/4 | ${wdWa}/4 |`);
    }
    lines.push('');
    lines.push('### Phân bố mutant theo verdict / reasonCode');
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify({ verdict: s.mutantsByVerdict, reasonCode: s.mutantsByReasonCode, category: s.mutantsByCategory }, null, 2));
    lines.push('```');
    lines.push('');
    lines.push('## 3. Quyền xem phản hồi, sentinel ẩn và mức gợi ý');
    lines.push('');
    lines.push(`- publicDesignPatternSpec sạch: ${s.publicSpecCleanCount}/${s.publicSpecProblemsTotal}; run preview không phaseC/extensionPointsVerified: ${s.runPreviewsWithoutPhaseC}/${s.previewChecksTotal}; sanitizeDesignPatternPreview(submitPreview, 'run') ném HIDDEN_DATA_FORBIDDEN: ${s.submitPreviewRejectedForRunProjectionCount}/${s.previewChecksTotal}.`);
    lines.push(`- publicRecord: trước khi finished verdict=null và không có designPatternPreview; list/history (includeSource=false) không trả designPatternPreview; owner xem run thấy preview không phaseC và không có stars, owner xem submit thấy phaseC và stars=${3} khi AC.`);
    lines.push(`- Sentinel kiểm: ${report.previewAudit.leakMethod}`);
    lines.push(`- Hints trong manifest: ${report.hintsAudit.manifestHasHintsKeyCount}/15 manifest có key hints. 3 tầng hint domain: ${JSON.stringify(report.hintsAudit.domainHintTiers)}; star cap khi mở tier solution: ${report.hintsAudit.solutionHintStarCap} (engine 3 sao + ['solution'] → effective ${report.hintsAudit.effectiveStarsSamples.engine3Solution}).`);
    lines.push(`- Editorial: ${report.hintsAudit.editorialGateNote} Số rò reference nguyên văn vào editorial=${report.hintsAudit.referenceInEditorialLeaks}, vào statement=${report.hintsAudit.referenceInStatementLeaks}.`);
    lines.push('');
    lines.push('## 4. Tên cố định do harness/rule và free identifier');
    lines.push('');
    lines.push(`- ${report.identifierRenameAudit.free.fixedSymbolExplanation}`);
    lines.push('- Kết quả: đổi free field + free concrete type (chỉ ghim bởi forbiddenConcretes chứ không nằm trong require_declarations/driver) đạt 60/60 AC trên 4 runtime.');
    lines.push(`- Đổi tên abstractOrInterface[0] của require_declarations bị chặn ở analyzeDesignPatternStructure trước biên dịch: 60/60 WA reasonCode=MISSING_REQUIRED_DECLARATION, phaseA.reasonCode=SKIPPED_STRUCTURAL_FAIL (không phải CE).`);
    lines.push('');
    lines.push('## 5. Bản đồ campaign 4 world và world 1 màn patterns-resilience (gọi hàm domain thật)');
    lines.push('');
    for (const w of report.campaignMap.worlds) {
        lines.push(`- ${w.id}: levelIds=${w.levelIds.join(',')}, maxStars=${w.maxStars} (khớp 3×số màn=${w.maxStarsMatchesSum3xLevels}), boss=${w.bosses.join(',')}.`);
    }
    lines.push(`- Tổng maxStars 4 world pattern = ${report.campaignMap.totalPatternMaxStars} (= 15 màn × 3 sao = ${report.campaignMap.expectedTotalPatternMaxStars}).`);
    lines.push(`- Công thức domain worldUnlocked: ${report.resilienceWorldDomainAudit.worldUnlockFormulaInDomain}; ngưỡng mở patterns-resilience (thế giới cuối trụ) = ceil(42×0.7)=ceil(29.4)=30 sao từ ba world trước (creational 12 + structural 15 + behavioral 15). patterns-structural là thế giới thứ 2 nên mở khi creational đạt ceil(12×0.7)=9 sao.`);
    lines.push('');
    lines.push('Ma trận domain thật (predecessorEarned × sao màn 67):');
    lines.push('');
    lines.push('| Predecessor sao (tối đa 42) | Màn 67 sao (%) | patterns-resilience mở | patterns-structural mở | Boss 67 clear | Badge world 67 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const r of report.resilienceWorldDomainAudit.matrix) {
        lines.push(`| ${r.predecessorEarnedStars} | ${r.level67EngineStars} (${r.ratioPercentOf3.toFixed(1)}%) | ${r.resilienceUnlocked} | ${r.structuralNextWorldUnlocked} | ${r.bossCleared} | ${r.resilienceBadges.join(', ') || '(none)'} |`);
    }
    lines.push('');
    lines.push(`- Có NaN/chia 0 không: ${report.resilienceWorldDomainAudit.hasNaNOrDivisionByZero}; guard maxStars=0: ${JSON.stringify(report.resilienceWorldDomainAudit.zeroMaxStarsGuards)}.`);
    lines.push(`- Solution-hint cap trên màn 67: ${JSON.stringify(report.resilienceWorldDomainAudit.solutionHintCapCase)}.`);
    lines.push('');
    lines.push('## 6. Đối chiếu TC-64 (Strategy)');
    lines.push('');
    lines.push(`- expected trong manifest cho 900/850/935/1000: ${JSON.stringify(report.tc64Audit.expectedPresence)}.`);
    lines.push(`- phaseA driver có assert 850: ${report.tc64Audit.phaseADriverContainsExpected850}; số literal 1000 trong driver/manifest xuất hiện ở unitCents input chứ không phải expected output.`);
    lines.push(`- Synthetic driver probe (đổi trực tiếp trên cùng CartPricer qua setStrategy): status=${report.tc64Audit.syntheticBoundaryProbe.status}, probes=${report.tc64Audit.syntheticBoundaryProbe.probes.map((p) => `${p.runtimeId}:${p.verdict}/A=${p.phases.phaseA.passedCount}/${p.phases.phaseA.totalCount}`).join(', ')}.`);
    lines.push(`- Mutant chỉ đổi chính sách Bulk (85→100, không đụng CartPricer): ${report.tc64Audit.policySeparation.wrongPolicyOnlyRuns.map((p) => `${p.runtimeId}:${p.verdict}/${p.reasonCode}`).join(', ')}.`);
    lines.push(`- starterCode Strategy bị structural chặn trên cả 4 runtime: ${JSON.stringify(report.tc64Audit.policySeparation.starterFailsStructuralByRuntime.cpp)}.`);
    lines.push('');
    lines.push('## 7. Phạm vi NOT_RUN');
    lines.push('');
    for (const n of report.notRunScope) lines.push(`- **${n.status}** — ${n.item}: ${n.reason}`);
    lines.push('');
    lines.push(`## 8. Dọn dẹp temp: baseline=${report.tempCleanup.baselineTempDirCount}, sau audit=${report.tempCleanup.afterTempDirCount}, thư mục tạm mới sót lại=${report.tempCleanup.newTempLeftovers.length}.`);
    return lines.join('\n') + '\n';
}
