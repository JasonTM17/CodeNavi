#!/usr/bin/env node
/**
 * Read-only duplication baseline scanner for O6.
 *
 * Classes are deliberately reported separately and never summed into a fake
 * "duplication ratio":
 *   - text:   six-line normalized windows (>=150 chars) with longest shared block per file pair
 *   - syntax: TypeScript-parser function bodies (>=6 lines) keyed by node kinds plus
 *             identifier and string/number literal text
 *
 * Output contains only relative paths, line ranges, opaque group ids and counts;
 * never raw source. Protected `.env*` files are skipped before reading. A baseline
 * file may annotate groups with decision/owner/reason/testCase; when provided,
 * only groups absent from the baseline are reported as new.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

export const SOURCE_ROOTS = Object.freeze(['apps', 'packages', 'workers', 'infra', 'tests', 'content']);
const IGNORED_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.cache', 'dist', '.git', 'artifacts', 'coverage']);
const SOURCE_FILE = /\.(?:js|mjs|cjs|ts|tsx|cts|py|css|sh|java|hpp|html)$/i;
const DOCKERFILE = /(?:^|\/)Dockerfile(?:\.[A-Za-z0-9_-]+)?$/;

function toPosix(path) {
    return path.replace(/\\/g, '/');
}

function isProtectedName(name) {
    return String(name).toLowerCase().startsWith('.env');
}

export function collectSourceFiles(root) {
    const found = [];
    const walk = (absolute, relativeDir = '') => {
        for (const entry of readdirSync(absolute, { withFileTypes: true })) {
            if (isProtectedName(entry.name)) continue;
            if (entry.isDirectory()) {
                if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
                walk(resolve(absolute, entry.name), relativeDir ? `${relativeDir}/${entry.name}` : entry.name);
                continue;
            }
            if (!entry.isFile()) continue;
            const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            if (SOURCE_FILE.test(entry.name) || DOCKERFILE.test(relativePath)) found.push(relativePath);
        }
    };
    for (const zone of SOURCE_ROOTS) {
        const absolute = resolve(root, zone);
        if (!existsSync(absolute) || !statSync(absolute).isDirectory()) continue;
        walk(absolute, zone);
    }
    return found.sort();
}

export function normalizeTextFile(text) {
    const lines = String(text ?? '').split(/\r?\n/);
    const kept = [];
    for (let index = 0; index < lines.length; index += 1) {
        const trimmed = lines[index].trim();
        if (!trimmed) continue;
        if (!/[\p{L}\p{N}]/u.test(trimmed)) continue;
        if (/^(?:\/\/|#|\*|\/\*|--)/.test(trimmed)) continue;
        if (/^(?:import\b|from\s)/.test(trimmed)) continue;
        kept.push({ text: trimmed, line: index + 1 });
    }
    return kept;
}

function shortHash(text) {
    return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

export function textDuplicateGroups(files, { windowLines = 6, minChars = 150, maxGroupPositions = 50 } = {}) {
    const normalized = files.map((file) => ({
        path: toPosix(file.path),
        lines: normalizeTextFile(file.text),
    }));
    const linesByPath = new Map(normalized.map((file) => [file.path, file.lines]));
    const windows = [];
    for (const file of normalized) {
        for (let index = 0; index + windowLines <= file.lines.length; index += 1) {
            const slice = file.lines.slice(index, index + windowLines);
            const text = slice.map((line) => line.text).join('\n');
            if (text.length < minChars) continue;
            windows.push({ path: file.path, index, text });
        }
    }
    const groups = new Map();
    for (const window of windows) {
        const bucket = groups.get(window.text) ?? [];
        bucket.push(window);
        groups.set(window.text, bucket);
    }
    const bestByPair = new Map();
    for (const [windowText, positions] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        if (positions.length < 2 || positions.length > maxGroupPositions) continue;
        for (let leftIndex = 0; leftIndex < positions.length; leftIndex += 1) {
            for (let rightIndex = leftIndex + 1; rightIndex < positions.length; rightIndex += 1) {
                const left = positions[leftIndex];
                const right = positions[rightIndex];
                const leftLines = linesByPath.get(left.path);
                const rightLines = linesByPath.get(right.path);
                let length = windowLines;
                while (
                    left.index + length < leftLines.length &&
                    right.index + length < rightLines.length &&
                    leftLines[left.index + length].text === rightLines[right.index + length].text
                ) {
                    length += 1;
                }
                if (left.path === right.path && Math.abs(left.index - right.index) < length) continue;
                const pairKey = left.path === right.path
                    ? `${left.path}#self`
                    : [left.path, right.path].sort().join('\u0000');
                const blockText = leftLines
                    .slice(left.index, left.index + length)
                    .map((line) => line.text)
                    .join('\n');
                const candidate = {
                    group: `text:${shortHash(blockText)}`,
                    kind: 'text',
                    paths: left.path === right.path ? [left.path] : [left.path, right.path].sort(),
                    ranges: [
                        {
                            path: left.path,
                            startLine: leftLines[left.index].line,
                            endLine: leftLines[left.index + length - 1].line,
                        },
                        ...(left.path === right.path
                            ? []
                            : [
                                  {
                                      path: right.path,
                                      startLine: rightLines[right.index].line,
                                      endLine: rightLines[right.index + length - 1].line,
                                  },
                              ]),
                    ],
                    lines: length,
                    chars: blockText.length,
                };
                const existing = bestByPair.get(pairKey);
                if (
                    !existing ||
                    candidate.lines > existing.lines ||
                    (candidate.lines === existing.lines && candidate.ranges[0].startLine < existing.ranges[0].startLine)
                ) {
                    bestByPair.set(pairKey, candidate);
                }
            }
        }
    }
    return [...bestByPair.values()].sort(
        (a, b) =>
            a.paths.join('|').localeCompare(b.paths.join('|')) ||
            a.ranges[0].startLine - b.ranges[0].startLine ||
            a.group.localeCompare(b.group),
    );
}

function isFunctionLikeWithBody(ts, node) {
    return (
        (ts.isFunctionDeclaration(node) ||
            ts.isFunctionExpression(node) ||
            ts.isArrowFunction(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isConstructorDeclaration(node)) &&
        node.body
    );
}

function collectBodyTokens(ts, node, out) {
    if (ts.isIdentifier(node)) {
        out.push(`id:${node.text}`);
        return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        out.push(`str:${node.text}`);
        return;
    }
    if (ts.isNumericLiteral(node)) {
        out.push(`num:${node.text}`);
        return;
    }
    out.push(String(node.kind));
    node.forEachChild((child) => collectBodyTokens(ts, child, out));
}

export function syntaxDuplicateGroups(files, { minLines = 6, maxPositions = 50 } = {}) {
    const ts = require('typescript');
    const groups = new Map();
    let parsedFiles = 0;
    for (const file of files) {
        const filePath = toPosix(file.path);
        if (!/\.(?:js|jsx|ts|tsx|cjs|mjs|cts)$/i.test(filePath)) continue;
        parsedFiles += 1;
        const sourceFile = ts.createSourceFile(filePath, file.text, ts.ScriptTarget.Latest, true);
        const visit = (node) => {
            if (isFunctionLikeWithBody(ts, node)) {
                const body = node.body;
                const startLine = sourceFile.getLineAndCharacterOfPosition(body.getStart(sourceFile)).line + 1;
                const endLine = sourceFile.getLineAndCharacterOfPosition(body.getEnd()).line + 1;
                if (endLine - startLine + 1 >= minLines) {
                    const tokens = [];
                    collectBodyTokens(ts, body, tokens);
                    const signature = tokens.join('|');
                    if (signature) {
                        const bucket = groups.get(signature) ?? [];
                        bucket.push({ path: filePath, startLine, endLine });
                        groups.set(signature, bucket);
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sourceFile);
    }
    const out = [];
    for (const [signature, positions] of groups) {
        if (positions.length < 2 || positions.length > maxPositions) continue;
        positions.sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine);
        out.push({
            group: `syntax:${shortHash(signature)}`,
            kind: 'syntax',
            positions,
            occurrences: positions.length,
        });
    }
    return {
        parsedFiles,
        groupCount: out.length,
        groups: out.sort((a, b) => a.group.localeCompare(b.group)),
    };
}

export function scanDuplication(root, options = {}) {
    const files = collectSourceFiles(root).map((path) => ({
        path,
        text: readFileSync(resolve(root, path), 'utf8'),
    }));
    const textPairs = textDuplicateGroups(files, options.text);
    const syntax = syntaxDuplicateGroups(files, options.syntax);
    return {
        schemaVersion: 1,
        tool: 'infra/scripts/gates/duplication-baseline.mjs',
        scope: {
            roots: [...SOURCE_ROOTS],
            filesScanned: files.length,
        },
        text: {
            pairCount: textPairs.length,
            pairCountWithoutTests: textPairs.filter((pair) => !pair.paths.some((path) => path.startsWith('tests/'))).length,
            candidatePairs: textPairs,
        },
        syntax,
    };
}

export function baselineEntriesFromScan(scan, annotations = {}) {
    const entries = [];
    for (const pair of scan.text?.candidatePairs ?? []) {
        entries.push({
            group: pair.group,
            kind: 'text',
            paths: pair.paths,
            ranges: pair.ranges,
            ...(annotations[pair.group] ?? { decision: 'pending', owner: 'unassigned', reason: '', testCase: '' }),
        });
    }
    for (const group of scan.syntax?.groups ?? []) {
        entries.push({
            group: group.group,
            kind: 'syntax',
            positions: group.positions,
            ...(annotations[group.group] ?? { decision: 'pending', owner: 'unassigned', reason: '', testCase: '' }),
        });
    }
    return entries;
}

export function diffAgainstBaseline(scan, baseline) {
    const baselineEntries = Array.isArray(baseline?.entries) ? baseline.entries : [];
    const known = new Set(baselineEntries.map((entry) => entry?.group).filter(Boolean));
    if (known.size === 0) {
        return {
            baselineApplied: false,
            newTextPairs: scan.text.candidatePairs,
            newSyntaxGroups: scan.syntax.groups,
            newGroupCount: scan.text.candidatePairs.length + scan.syntax.groups.length,
        };
    }
    const newTextPairs = scan.text.candidatePairs.filter((pair) => !known.has(pair.group));
    const newSyntaxGroups = scan.syntax.groups.filter((group) => !known.has(group.group));
    return {
        baselineApplied: true,
        newTextPairs,
        newSyntaxGroups,
        newGroupCount: newTextPairs.length + newSyntaxGroups.length,
    };
}

function parseArgs(argv) {
    const args = { root: resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), baseline: null, out: null };
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        if (token === '--root') args.root = resolve(argv[++index]);
        else if (token === '--baseline') args.baseline = resolve(argv[++index]);
        else if (token === '--out') args.out = resolve(argv[++index]);
        else if (token === '--help') args.help = true;
        else throw new Error(`Unknown argument: ${token}`);
    }
    return args;
}

export function runCli(argv = process.argv.slice(2)) {
    let args;
    try {
        args = parseArgs(argv);
    } catch (error) {
        console.error(`duplication-baseline: ${error.message}`);
        return 2;
    }
    if (args.help) {
        console.log('Usage: node infra/scripts/gates/duplication-baseline.mjs [--root <dir>] [--baseline <json>] [--out <json>]');
        return 0;
    }
    try {
        const scan = scanDuplication(args.root);
        let output = scan;
        if (args.baseline) {
            const baseline = JSON.parse(readFileSync(args.baseline, 'utf8'));
            const diff = diffAgainstBaseline(scan, baseline);
            output = {
                schemaVersion: 1,
                tool: scan.tool,
                scope: scan.scope,
                baselineApplied: diff.baselineApplied,
                text: { pairCount: scan.text.pairCount, pairCountWithoutTests: scan.text.pairCountWithoutTests },
                syntax: { parsedFiles: scan.syntax.parsedFiles, groupCount: scan.syntax.groupCount },
                newGroupCount: diff.newGroupCount,
                newTextPairs: diff.newTextPairs,
                newSyntaxGroups: diff.newSyntaxGroups,
            };
        }
        const text = `${JSON.stringify(output, null, 2)}\n`;
        if (args.out) {
            mkdirSync(dirname(args.out), { recursive: true });
            writeFileSync(args.out, text, 'utf8');
            console.log(`Wrote duplication scan to ${args.out}`);
        } else {
            process.stdout.write(text);
        }
        return 0;
    } catch (error) {
        console.error(`duplication-baseline internal error: ${error.message}`);
        return 2;
    }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    process.exitCode = runCli(process.argv.slice(2));
}
