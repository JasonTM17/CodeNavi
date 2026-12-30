// Documentation reference gate: markdown links must resolve, and any inline-code path under a
// current taxonomy root must exist in this working tree.
//
// Three classes of non-resolving mention are legitimate, so they are reported but never fail:
//   UPSTREAM    paths that live in the pinned Hydro upstream tree, which standalone does not vendor
//   KNOWN-GAP   a deliverable the repo knowingly lacks yet (reason recorded below)
//   HISTORICAL  a superseded layout path inside a dated record: either a file marked
//               `<!-- layout: historical -->`, or a fenced block whose header line says the block is
//               historical evidence rather than a runnable command
// Everything else that fails to resolve is DEADLINK/DEADPATH and exits 1.
//
// Usage: node infra/scripts/gates/check-doc-links.mjs <file>…   |   --self-test
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '..', '..', '..');
const UPSTREAM = /^(?:packages\/(?:hydrooj|hydrojudge|ui-default)\b|build\/|docs\/upstream\b|examples\/codenavi-problems\b)/;
const KNOWN_GAPS = new Map();
// Roots that belong to the ADR 0009 taxonomy: a backticked path here claims to exist now.
const CURRENT = /^(?:apps|packages|workers|content|infra|tests|docs|examples)\//;
// Layouts superseded by ADR 0009. `content/problems/...` is current; bare `problems/...` is not.
const RETIRED = new RegExp([
    String.raw`(?<!content/)\b(?:modules|plugins|deploy|services|scripts|tests)/codenavi[a-z-]*\b`,
    String.raw`\b(?:backend|frontend)/src\b`,
    String.raw`\btests/backend\b`,
    String.raw`\b(?:build|frontend)/\w+-worker\b`,
    String.raw`(?<!content/)\bproblems/(?:algorithms|sql|system-design|design-patterns)\b`,
    String.raw`(?<!content/)\bdocs/codenavi\b`,
].join('|'), 'g');
// Non-global twin: `.test()` on the global form advances lastIndex and would silently skip
// alternating matches across calls.
const RETIRED_ONE = new RegExp(RETIRED.source);
const HISTORICAL_FENCE = /historical|evidence record|not a runnable/i;

// Prose lines that make live path claims: blockquote banners map old→new deliberately, and a fence
// labelled as historical is an evidence record, so both are excluded from path checking.
export function currentClaims(text) {
    const kept = [];
    const lines = text.split('\n');
    let inFence = false;
    let skip = false;
    for (const [index, line] of lines.entries()) {
        if (/^```/.test(line)) {
            if (!inFence) {
                inFence = true;
                skip = HISTORICAL_FENCE.test(lines.slice(index + 1, index + 3).join(' '));
            } else {
                inFence = false;
                skip = false;
            }
            continue;
        }
        if (inFence ? skip : /^\s*>/.test(line)) continue;
        kept.push({ line, number: index + 1 });
    }
    return kept;
}

export function scan(rel, text) {
    const here = dirname(resolve(root, rel));
    const failures = [];
    const notes = [];
    const fileIsHistorical = /<!--[^>]*\blayout:\s*historical\b/.test(text);
    for (const m of text.matchAll(/\[([^\]]+)\]\(([^)#?\s]+)(?:[#?][^)]*)?\)/g)) {
        const target = m[2];
        if (/^(?:https?:|mailto:|#)/.test(target)) continue;
        if (!existsSync(resolve(here, target))) failures.push(`DEADLINK ${rel}: [${m[1]}](${target})`);
    }
    const retired = new Set();
    for (const { line, number } of currentClaims(text)) {
        const flagged = new Set();
        for (const m of line.matchAll(/`([A-Za-z0-9_./-]+\/?)`/g)) {
            const path = m[1].replace(/\/+$/, '');
            if (path.includes('*')) continue;
            if (KNOWN_GAPS.has(path)) {
                notes.push(`KNOWN-GAP ${rel}:${number} ${path} (${KNOWN_GAPS.get(path)})`);
                continue;
            }
            if (UPSTREAM.test(path)) {
                notes.push(`UPSTREAM ${rel}:${number} ${path}`);
                continue;
            }
            if (RETIRED_ONE.test(path)) {
                if (fileIsHistorical) {
                    retired.add(path);
                    continue;
                }
                flagged.add(path.match(RETIRED)[0]);
                failures.push(`DEADPATH ${rel}:${number}: ${m[1]} (retired layout in a current doc)`);
                continue;
            }
            if (!CURRENT.test(path)) continue;
            if (!existsSync(resolve(root, path))) {
                // A dated record marked `layout: historical` must not be rewritten every time a
                // current layout moves; its provenance is the value. Current docs still fail.
                if (fileIsHistorical) notes.push(`HISTORICAL-MISSING ${rel}:${number} ${path} (superseded after the record date)`);
                else failures.push(`DEADPATH ${rel}:${number}: ${m[1]}`);
            }
        }
        // Bare command arguments are as binding as backticked ones: a live fence that runs a
        // superseded path is the drift this gate exists to catch.
        for (const m of line.matchAll(RETIRED)) {
            if (fileIsHistorical) retired.add(m[0]);
            else if (!flagged.has(m[0])) failures.push(`DEADPATH ${rel}:${number}: ${m[0]} (retired layout in a current doc)`);
        }
    }
    if (fileIsHistorical && retired.size) notes.push(`HISTORICAL ${rel}: ${retired.size} superseded path mention(s)`);
    return { failures, notes };
}

// Every case asserts both directions: the gate must catch a bad reference and must not invent one
// for an allowed class. Without the negative cases the gate would pass while detecting nothing.
function selfTest() {
    const cases = [
        ['real link and path', '[app](architecture.md) lives in `apps/api/src/app.ts`', 0],
        ['dead link', '[gone](no-such-file-9f3c2a.md)', 1],
        ['missing current path', '`apps/api/src/not-really-there-9f3c2a.ts`', 1],
        ['missing current path in historical doc', '<!-- layout: historical — dated record -->\n\n`apps/api/src/not-really-there-9f3c2a.ts`', 0],
        ['retired path in current doc', '`plugins/codenavi-core`', 1],
        ['retired path in historical doc', '<!-- layout: historical — dated record -->\n\n`plugins/codenavi-core`', 0],
        ['retired path in labelled fence', '```sh\n# Historical (2026-11-27) — not a runnable command.\nnode plugins/codenavi-core/index.ts\n```', 0],
        ['retired path in live fence', '```sh\nnode plugins/codenavi-core/index.ts\n```', 1],
        ['current content taxonomy', '`content/problems/algorithms` and `content/problems/sql`', 0],
        ['upstream lineage path', '`packages/hydrooj/src/model/record.ts`', 0],
        ['root notices file resolves', '`THIRD_PARTY_NOTICES.md`', 0],
        ['rule name is not a path', '`packages-no-apps` and `workers-leaf`', 0],
    ];
    let mismatches = 0;
    for (const [name, doc, expected] of cases) {
        RETIRED.lastIndex = 0;
        const { failures } = scan('docs/self-test-fixture.md', doc);
        const ok = failures.length === expected;
        if (!ok) mismatches++;
        console.log(`${ok ? 'PASS' : 'FAIL'} self-test ${name}: ${failures.length} failure(s), expected ${expected}`);
    }
    if (mismatches) {
        console.log(`${mismatches} self-test case(s) failed`);
        process.exit(1);
    }
}

// With no file arguments the gate walks the repository itself, so `npm run check:docs` behaves the
// same on Windows, Linux and macOS without shell globbing.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.venv', 'scratch', 'plans', '.qoder', '.agentkit', '.claude', '.codex', '.agents', '.devin', '.opencode', '.cursor', '.grok', '.dsh', '.omp']);
// Kit-managed instruction files may point at other repositories by design (AgentKit source, runtimes),
// so their paths are not claims about this tree.
const SKIP_FILES = new Set(['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'OPENCODE.md']);
function collectMarkdown(dir) {
    const found = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = resolve(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name)) found.push(...collectMarkdown(abs));
        } else if (entry.name.endsWith('.md') && !SKIP_FILES.has(entry.name)) {
            found.push(relative(root, abs).replaceAll('\\', '/'));
        }
    }
    return found;
}

// CLI runs the gate when invoked directly; the module stays importable so tests can call scan().
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
let bad = 0;
const notes = [];
let args = invokedDirectly ? process.argv.slice(2) : [];
const runSelfTest = args.includes('--self-test');
args = args.filter((a) => a !== '--self-test');
if (runSelfTest) selfTest();
if (invokedDirectly && args.length === 0) args = collectMarkdown(root);
for (const rel of args) {
    const { failures, notes: fileNotes } = scan(rel, readFileSync(resolve(root, rel), 'utf8'));
    for (const f of failures) console.log(f);
    notes.push(...fileNotes);
    bad += failures.length;
}
if (invokedDirectly) {
    for (const note of notes) console.log(note);
    console.log(bad ? `${bad} unresolved reference(s)` : `All current-layout doc references resolve (${args.length} files).`);
    process.exit(bad ? 1 : 0);
}
