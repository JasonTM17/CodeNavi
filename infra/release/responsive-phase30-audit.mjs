/**
 * Phase 30 — responsive layout 320–1920 CSS px, zoom 200%, orientation,
 * virtual-keyboard emulation, pane/tab state preservation and before/after audit.
 *
 * Real Chromium via playwright-core (launched by design-layout-audit.mjs helper).
 * Pages are served exclusively through Playwright context.route wildcard on a
 * virtual origin (0 HTTP listening sockets). Never reads plans/ or .git.
 *
 * Committed SVGs are deterministic DOM-geometry renders reconstructed from real
 * getBoundingClientRect() boxes and computed styles — labelled explicitly as
 * "DOM-geometry SVG render (không phải raster screenshot)". Optional raster PNGs
 * go ONLY to an explicit scratch screenshotDir and are never committed.
 *
 * CLI:
 *   node infra/release/responsive-phase30-audit.mjs --write [--screenshots <dir>]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchAuditBrowser } from './design-layout-audit.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const EVIDENCE_REL = 'infra/release/responsive-phase30-evidence-v1.json';
export const SVG_BEFORE_REL = 'infra/release/responsive-phase30-before-v1.svg';
export const SVG_AFTER_REL = 'infra/release/responsive-phase30-after-v1.svg';
export const VIRTUAL_ORIGIN = 'http://r30-audit.local';
export const HARNESS_URL = `${VIRTUAL_ORIGIN}/studio`;

export const SWEEP_WIDTHS = Object.freeze([1920, 1366, 1280, 1024, 900, 768, 640, 390, 360, 320]);
export const CANONICAL_WIDTHS = Object.freeze([320, 390, 768, 1366, 1920]);
export const CONTAINER_WIDTHS = Object.freeze([1180, 1024, 860, 760, 640, 520, 440, 360]);
export const BEFORE_ID = 'baseline-fixed-3col-harness';
export const AFTER_ID = 'responsive-content-driven-harness';

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
};

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object' && value.constructor === Object) {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonical(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

export function computePayloadSha256(evidence) {
    const { payloadSha256, ...rest } = evidence;
    void payloadSha256;
    return createHash('sha256').update(serializeCanonical(rest), 'utf8').digest('hex');
}

export function finalizeEvidence(evidenceCore) {
    const withHash = { ...evidenceCore, payloadSha256: computePayloadSha256(evidenceCore) };
    return { object: withHash, text: serializeCanonical(withHash) };
}

export function sha256Hex(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function loadProblemFixtures(rootDir = REPO_ROOT) {
    const algoRoot = join(rootDir, 'content', 'problems', 'algorithms');
    const dirs = readdirSync(algoRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    const findDir = (prefix) => {
        const match = dirs.find((d) => d.startsWith(`${prefix}-`));
        assert.ok(match, `problem directory ${prefix}-* must exist in content/problems/algorithms`);
        return match;
    };
    const toText = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
    return [1, 21].map((problemNumber) => {
        const dirName = findDir(String(problemNumber).padStart(2, '0'));
        const relPath = `content/problems/algorithms/${dirName}/problem.json`;
        const raw = JSON.parse(readFileSync(join(rootDir, relPath), 'utf8'));
        return {
            problemNumber,
            dirName,
            sourceRel: relPath,
            title: raw.title,
            difficulty: raw.difficulty,
            statementVi: raw.statement.vi,
            samples: (raw.samples || []).slice(0, 2).map((s) => ({
                input: toText(s.input),
                expected: toText(s.expected),
            })),
            starterJs: raw.starterCode?.javascript || '// starter',
        };
    });
}

function xmlEscape(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const r2 = (n) => {
    const v = Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    return Object.is(v, -0) ? 0 : v;
};

/**
 * Pure deterministic DOM-geometry SVG generator.
 * Every panel is drawn from measured DOM rects scaled into a card, with a dashed
 * border marking the real viewport width and an optional keyboard occlusion band.
 */
export function buildGeometrySvg({ variant, title, subtitle, panels }) {
    const cols = 5;
    const cardW = 348;
    const cardH = 470;
    const gapX = 16;
    const gapY = 22;
    const marginX = 24;
    const top = 112;
    const rows = Math.ceil(panels.length / cols);
    const width = marginX * 2 + cols * cardW + (cols - 1) * gapX;
    const height = top + rows * cardH + (rows - 1) * gapY + 78;
    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, Arial, sans-serif">`);
    parts.push('  <rect x="0" y="0" width="' + width + '" height="' + height + '" fill="#f8fafc"/>');
    parts.push(`  <text x="${marginX}" y="34" font-size="20" font-weight="700" fill="#0f172a">${xmlEscape(title)}</text>`);
    parts.push(`  <text x="${marginX}" y="56" font-size="12" fill="#334155">${xmlEscape(subtitle)}</text>`);
    parts.push(`  <text x="${marginX}" y="76" font-size="12" font-weight="700" fill="#b91c1c">DOM-geometry SVG render (không phải raster screenshot) — dựng từ getBoundingClientRect thật</text>`);
    parts.push(`  <text x="${marginX}" y="95" font-size="11" fill="#475569">Khung nét đứt = biên viewport CSS px · dải vàng = vùng bàn phím giả lập che phía dưới · hộp đỏ = phần tử bị cắt / nút nộp bị che</text>`);

    panels.forEach((panel, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cx = marginX + col * (cardW + gapX);
        const cy = top + row * (cardH + gapY);
        const clipId = `clip-${variant}-${idx}`;
        parts.push(`  <defs><clipPath id="${clipId}"><rect x="${r2(cx + 10)}" y="${r2(cy + 92)}" width="${cardW - 20}" height="306"/></clipPath></defs>`);
        parts.push(`  <rect x="${r2(cx)}" y="${r2(cy)}" width="${cardW}" height="${cardH}" rx="8" fill="#ffffff" stroke="#cbd5e1"/>`);
        parts.push(`  <text x="${r2(cx + 12)}" y="${r2(cy + 22)}" font-size="13" font-weight="700" fill="#0f172a">${xmlEscape(panel.label)}</text>`);
        parts.push(`  <text x="${r2(cx + 12)}" y="${r2(cy + 40)}" font-size="11" fill="#334155">${xmlEscape(`Tràn ngang: ${panel.metrics.overflowPx}px · Phần tử cắt: ${panel.metrics.clippedCount} (nút: ${panel.metrics.clippedActionCount})`)}</text>`);
        parts.push(`  <text x="${r2(cx + 12)}" y="${r2(cy + 56)}" font-size="11" fill="#334155">${xmlEscape(`Pane hiện: ${panel.metrics.visiblePaneCount} · Hàng 1: ${panel.metrics.topRowColumnCount} cột · Bảng cuộn riêng: ${panel.metrics.tableLocalScroll ? 'Có' : 'Không'}`)}</text>`);
        const okColor = panel.metrics.submitOk ? '#15803d' : '#b91c1c';
        parts.push(`  <text x="${r2(cx + 12)}" y="${r2(cy + 74)}" font-size="11" font-weight="700" fill="${okColor}">${xmlEscape(panel.metrics.submitLabel)}</text>`);

        const drawX = cx + 10;
        const drawY = cy + 92;
        const drawW = cardW - 20;
        const drawH = 306;
        const totalSpanY = panel.keyboardZoneTop != null
            ? Math.max(panel.keyboardZoneBottom || panel.keyboardZoneTop + 200, panel.viewportHeight)
            : Math.max(panel.viewportHeight, ...panel.boxes.map((b) => b.y + b.height), 1);
        const maxBoxRight = panel.boxes.reduce((m, b) => Math.max(m, b.x + b.width), panel.viewportWidth);
        const spanX = Math.max(panel.viewportWidth, Math.min(maxBoxRight, panel.viewportWidth * 4.2));
        const s = Math.min(drawW / Math.max(spanX, 1), drawH / Math.max(totalSpanY, 1));
        const vbW = r2(panel.viewportWidth * s);
        const vbH = r2(panel.viewportHeight * s);

        parts.push(`  <g clip-path="url(#${clipId})">`);
        parts.push(`    <rect x="${r2(drawX)}" y="${r2(drawY)}" width="${vbW}" height="${vbH}" fill="#ffffff" stroke="#0f172a" stroke-width="1.4" stroke-dasharray="4 3"/>`);
        if (panel.keyboardZoneTop != null) {
            const ky = r2(drawY + panel.keyboardZoneTop * s);
            const kh = r2(Math.max(24, ((panel.keyboardZoneBottom || panel.keyboardZoneTop + 300) - panel.keyboardZoneTop) * s));
            parts.push(`    <rect x="${r2(drawX)}" y="${ky}" width="${vbW}" height="${kh}" fill="#fef08a" fill-opacity="0.65" stroke="#ca8a04" stroke-dasharray="3 3"/>`);
        }
        for (const b of panel.boxes) {
            const bx = r2(drawX + b.x * s);
            const by = r2(drawY + b.y * s);
            const bw = Math.max(1, r2(b.width * s));
            const bh = Math.max(1, r2(b.height * s));
            parts.push(`    <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="${b.bg}" fill-opacity="0.82" stroke="${b.stroke}" stroke-width="${b.highlight ? 1.6 : 0.8}"/>`);
            if (bw >= 42 && bh >= 16 && b.shortLabel) {
                parts.push(`    <text x="${r2(bx + 3)}" y="${r2(by + 12)}" font-size="10" font-weight="${b.highlight ? '700' : '400'}" fill="${b.textColor}">${xmlEscape(b.shortLabel)}</text>`);
            }
        }
        if (panel.keyboardZoneTop != null) {
            const ky = r2(drawY + panel.keyboardZoneTop * s);
            parts.push(`    <text x="${r2(drawX + 4)}" y="${r2(Math.min(ky + 13, drawY + drawH - 4))}" font-size="10" font-weight="700" fill="#854d0e" stroke="#ffffff" stroke-width="2.5" paint-order="stroke">${xmlEscape(`Bàn phím giả lập (top=${panel.keyboardZoneTop}px)`)}</text>`);
        }
        parts.push('  </g>');
    });

    parts.push(`  <text x="${marginX}" y="${r2(height - 34)}" font-size="12" font-weight="600" fill="#1e293b">${xmlEscape('Cùng một bài thật từ content/problems: ' + (panels[0]?.problemLabel || 'Problem #1'))}</text>`);
    parts.push(`  <text x="${marginX}" y="${r2(height - 14)}" font-size="11" fill="#475569">Bằng chứng đo lường đầy đủ nằm trong infra/release/responsive-phase30-evidence-v1.json; ảnh PNG raster chỉ lưu scratch ngoài git.</text>`);
    parts.push('</svg>');
    return `${parts.join('\n')}\n`;
}

function buildWideTableHtml() {
    const heads = Array.from({ length: 20 }, (_, i) => `<th scope="col">Cột_${i + 1}_mô_tả_rộng</th>`).join('');
    const rows = [0, 1, 2, 3].map((r) => `<tr>${Array.from({ length: 20 }, (_, c) => `<td>Giá trị dài cột ${c + 1} dòng ${r + 1} payload khóa ngoại</td>`).join('')}</tr>`).join('');
    return `<div class="cn-table-wrap r30-table-wrap" id="r30-table-wrap"><table class="cn-table r30-wide-table" id="r30-wide-table"><thead><tr>${heads}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function buildHarnessHtml(problems) {
    const wideTable = buildWideTableHtml();
    const baseTable = wideTable
        .replace('cn-table-wrap r30-table-wrap', 'r30-base-table-wrap')
        .replace('id="r30-table-wrap"', 'id="r30-base-table-wrap"')
        .replace('cn-table r30-wide-table', 'r30-base-table')
        .replace('id="r30-wide-table"', 'id="r30-base-table"');
    const problemJson = JSON.stringify(problems).replace(/</g, '\\u003c');
    return `<!doctype html>
<html lang="vi" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Phase 30 responsive audit harness</title>
<link rel="stylesheet" href="/src/styles/tokens.css">
<link rel="stylesheet" href="/src/styles/layout.css">
<style>
html, body { margin: 0; padding: 0; max-width: 100%; }
*, *::before, *::after { box-sizing: border-box; transition: none !important; animation: none !important; scroll-behavior: auto !important; }
#r30-app.cn-app {
    font-family: "Segoe UI", Arial, sans-serif;
    font-size: 14px;
    color: var(--text);
    background: var(--bg);
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    width: 100%;
    max-width: 100%;
    min-width: 0;
}
.r30-topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
    max-width: 100%;
}
.r30-brand { font-weight: 700; font-size: 16px; flex: 0 0 auto; }
.r30-topbar-problem { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; min-width: 0; flex: 1 1 180px; }
#r30-app[data-r30-show="baseline"] { overflow-x: visible !important; }
.r30-shell { width: 100%; max-width: 100%; padding: 8px; }
.r30-container { width: 100%; max-width: 100%; min-width: 0; margin: 0 auto; }
#r30-mobile-tabs { box-sizing: border-box; border: 1px solid var(--line); border-radius: 8px 8px 0 0; padding: 4px; background: var(--panel); }
#r30-mobile-tabs button { flex: 1 1 0; min-width: 0; min-height: 40px; white-space: normal; overflow-wrap: anywhere; border: 1px solid var(--line); border-radius: 6px; background: var(--panel); color: var(--text); padding: 2px 4px; }
#r30-mobile-tabs button.active { border-color: var(--accent); background: var(--soft); color: var(--accent-ink); font-weight: 700; }

#r30-container .r30-workspace.cn-workspace { height: auto; min-height: 0; padding: 0; gap: 8px; max-width: 100%; }
#r30-container .r30-pane-statement {
    overflow-anchor: none !important;
    min-width: 0;
    max-width: 100%;
    width: auto;
    max-height: 560px;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 0 14px 16px;
}
.r30-stmt-inner { min-width: 0; max-width: 100%; }
#r30-container .cn-left-tabs { margin: 0 -14px 10px; position: static; }
.r30-stmt-title { font-size: 18px; line-height: 1.3; margin: 8px 0; overflow-wrap: anywhere; word-break: normal; }
.r30-prose { white-space: pre-wrap; overflow-wrap: anywhere; word-break: normal; font-size: 14px; line-height: 1.65; margin: 0 0 10px; max-width: 100%; }
.r30-long-token { white-space: pre-wrap; overflow-wrap: anywhere; font-family: Consolas, monospace; font-size: 12px; margin: 8px 0; overflow: hidden; }
.r30-table-wrap.cn-table-wrap { display: block; width: 100%; max-width: 100%; overflow-x: auto; overflow-y: hidden; margin-top: 12px; }
.r30-wide-table { border-collapse: collapse; width: max-content; min-width: 100%; }
.r30-wide-table th, .r30-wide-table td { white-space: nowrap; padding: 6px 10px; border: 1px solid var(--line); font-size: 13px; }

#r30-container .r30-pane-editor { min-width: 0; max-width: 100%; min-height: 0; overflow: hidden; }
.r30-editor-toolbar { flex-wrap: wrap; max-width: 100%; }
.r30-editor-toolbar .cn-select { max-width: 100%; min-width: 0; }
.r30-editor-surface.cn-editor-surface { flex: none; height: clamp(150px, 36dvh, 320px); min-height: 150px; width: 100%; max-width: 100%; }
#r30-container .cn-app .cn-editor { min-height: 150px; overflow-anchor: none !important; }
.r30-editor { white-space: pre; overflow: auto; tab-size: 4; }
.r30-runbar.cn-runbar { flex-wrap: wrap; max-width: 100%; padding: 8px; gap: 8px; }
.r30-action-cluster { display: flex; flex-wrap: wrap; gap: 8px; max-width: 100%; align-items: center; }
.r30-runbar .cn-button { min-width: 0; max-width: 100%; white-space: nowrap; min-height: 36px; flex: 0 1 auto; }

#r30-container .r30-pane-results { min-width: 0; max-width: 100%; padding: 10px 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.r30-results-body { max-height: 260px; overflow: auto; min-height: 80px; padding: 0; }
.r30-code-pre.cn-pre { white-space: pre; overflow-x: auto; max-width: 100%; font-size: 12px; background: var(--code); padding: 8px; border-radius: 6px; }
.r30-sample-pre.cn-pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }

/* Content-driven layout modes (applied from pure decidePaneLayout on measured container width). */
#r30-container[data-r30-layout="three-columns"] #r30-workspace { display: grid !important; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) minmax(0, 0.85fr) !important; }
#r30-container[data-r30-layout="three-columns"] #r30-mobile-tabs { display: none !important; }
#r30-container[data-r30-layout="three-columns"] #r30-pane-statement { display: block !important; }
#r30-container[data-r30-layout="three-columns"] #r30-pane-editor { display: flex !important; }
#r30-container[data-r30-layout="three-columns"] #r30-pane-results { display: block !important; }

#r30-container[data-r30-layout="two-columns"] #r30-workspace { display: grid !important; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) !important; }
#r30-container[data-r30-layout="two-columns"] #r30-mobile-tabs { display: none !important; }
#r30-container[data-r30-layout="two-columns"] #r30-pane-statement { display: block !important; grid-column: 1; grid-row: 1; }
#r30-container[data-r30-layout="two-columns"] #r30-pane-editor { display: flex !important; grid-column: 2; grid-row: 1; }
#r30-container[data-r30-layout="two-columns"] #r30-pane-results { display: block !important; grid-column: 1 / -1; grid-row: 2; }

#r30-container[data-r30-layout="tabs"] #r30-workspace { display: block !important; }
#r30-container[data-r30-layout="tabs"] #r30-mobile-tabs { display: flex !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="statement"] #r30-pane-statement { display: block !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="statement"] #r30-pane-editor { display: none !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="statement"] #r30-pane-results { display: none !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="editor"] #r30-pane-statement { display: none !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="editor"] #r30-pane-editor { display: flex !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="editor"] #r30-pane-results { display: none !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="results"] #r30-pane-statement { display: none !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="results"] #r30-pane-editor { display: none !important; }
#r30-container[data-r30-layout="tabs"] #r30-workspace[data-r30-active-pane="results"] #r30-pane-results { display: block !important; }

/* Unadapted baseline fixture: fixed 3x320px grid, no local table scroll, no wrapping. */
.baseline-fixed-3col-harness { display: block; width: 100%; padding: 8px; }
.baseline-fixed-3col-harness .r30-base-grid { display: grid; grid-template-columns: 320px 320px 320px; gap: 12px; width: 984px; align-items: start; }
.baseline-fixed-3col-harness .r30-base-card { border: 1px solid #94a3b8; background: #ffffff; padding: 10px; width: 320px; overflow: visible; }
.baseline-fixed-3col-harness .r30-base-title { display: inline-block; white-space: nowrap; font-weight: 700; font-size: 18px; }
.baseline-fixed-3col-harness .r30-base-nowrap { white-space: nowrap; display: block; font-size: 14px; margin: 8px 0; }
.baseline-fixed-3col-harness table { border-collapse: collapse; white-space: nowrap; width: max-content; }
.baseline-fixed-3col-harness th, .baseline-fixed-3col-harness td { border: 1px solid #cbd5e1; padding: 6px 12px; font-size: 13px; white-space: nowrap; }
.baseline-fixed-3col-harness .r30-base-pre { white-space: pre; font-family: Consolas, monospace; font-size: 13px; margin: 8px 0; }
.baseline-fixed-3col-harness .r30-base-runbar { display: flex; flex-wrap: nowrap; width: max-content; gap: 8px; margin-top: 12px; background: #f1f5f9; padding: 8px; }
.baseline-fixed-3col-harness .r30-base-runbar button { flex: none; min-width: 96px; height: 36px; padding: 0 12px; white-space: nowrap; }
.baseline-fixed-3col-harness .r30-base-submit { background: #0f766e; color: #ffffff; border: 1px solid #0f766e; font-weight: 700; }
</style>
</head>
<body>
<div class="cn-app" id="r30-app" data-theme="light" data-skin="soft">
  <header class="r30-topbar">
    <span class="r30-brand">CodeNavi Studio</span>
    <span class="r30-topbar-problem" id="r30-topbar-problem"></span>
  </header>
  <main id="r30-after-shell" class="r30-shell" data-r30-fixture="${AFTER_ID}">
    <div id="r30-container" class="r30-container" data-r30-layout="three-columns">
      <div id="r30-mobile-tabs" class="cn-mobile-tabs r30-mobile-tabs" role="tablist" aria-label="Vùng làm việc">
        <button type="button" role="tab" data-r30-tab="statement" aria-selected="false">Đề bài</button>
        <button type="button" role="tab" data-r30-tab="editor" class="active" aria-selected="true">Soạn code</button>
        <button type="button" role="tab" data-r30-tab="results" aria-selected="false">Kết quả</button>
      </div>
      <div id="r30-workspace" class="cn-workspace r30-workspace" data-r30-layout="three-columns" data-r30-active-pane="editor">
        <section id="r30-pane-statement" class="cn-statement r30-pane-statement" data-r30-pane="statement" aria-label="Đề bài">
          <div class="r30-stmt-inner" id="r30-stmt-inner">
            <div class="cn-left-tabs"><span class="cn-left-tab active">Đề bài</span><span class="cn-left-tab">Gợi ý</span></div>
            <h2 class="r30-stmt-title" id="r30-stmt-title"></h2>
            <div class="cn-markdown r30-prose" id="r30-stmt-body"></div>
            <p class="r30-long-token" id="r30-long-token-probe">SELECT warehouse_id, SUM(package_delta) FROM inventory_ledger WHERE warehouse_id BETWEEN 100001 AND 999999 GROUP BY warehouse_id HAVING SUM(package_delta) &gt; 9007199254740993;</p>
            <div id="r30-samples-host"><pre class="cn-pre r30-sample-pre" id="r30-sample-in"></pre><pre class="cn-pre r30-sample-pre" id="r30-sample-out"></pre></div>
            ${wideTable}
          </div>
        </section>
        <section id="r30-pane-editor" class="cn-editor-column r30-pane-editor" data-r30-pane="editor" aria-label="Soạn code">
          <div class="cn-editor-toolbar r30-editor-toolbar">
            <select class="cn-select" aria-label="Ngôn ngữ lập trình"><option>JavaScript</option><option>C++</option></select>
            <span class="cn-draft-status" id="r30-draft-status">Bản nháp chung</span>
          </div>
          <div class="cn-editor-surface r30-editor-surface">
            <textarea class="cn-editor r30-editor" id="r30-editor" aria-label="Trình soạn thảo code" spellcheck="false"></textarea>
          </div>
          <div class="cn-runbar r30-runbar" id="r30-runbar">
            <div class="r30-action-cluster" id="r30-action-cluster">
              <button type="button" class="cn-button small" data-action="run" id="r30-run-btn">Chạy thử</button>
              <button type="button" class="cn-button small primary" data-action="submit" id="r30-submit-btn">Nộp bài</button>
            </div>
          </div>
        </section>
        <section id="r30-pane-results" class="r30-pane-results" data-r30-pane="results" aria-label="Kết quả">
          <div class="r30-results-head"><strong>Kết quả mẫu &amp; console</strong></div>
          <div class="r30-results-body" id="r30-results-body">
            <p id="r30-sample-summary"></p>
            <pre class="cn-pre r30-code-pre" id="r30-code-pre"></pre>
          </div>
        </section>
      </div>
    </div>
  </main>
  <main id="r30-baseline" class="baseline-fixed-3col-harness" data-r30-fixture="${BEFORE_ID}" style="display:none">
    <div class="r30-base-grid">
      <div class="r30-base-card" id="r30-base-card-1">
        <span class="r30-base-title" id="r30-base-title"></span>
        <span class="r30-base-nowrap" id="r30-base-nowrap"></span>
        <div id="r30-base-table-host">${baseTable}</div>
      </div>
      <div class="r30-base-card" id="r30-base-card-2">
        <span class="r30-base-title">Trình soạn thảo cố định</span>
        <textarea class="r30-base-editor" id="r30-base-editor" style="width:280px;height:340px;white-space:pre" aria-label="Baseline editor"></textarea>
        <div class="r30-base-runbar" id="r30-base-runbar">
          <button type="button">Chạy thử</button>
          <button type="button">Lưu nháp</button>
          <button type="button">Gợi ý</button>
          <button type="button" class="r30-base-submit" data-action="submit" id="r30-base-submit-btn">Nộp bài</button>
        </div>
      </div>
      <div class="r30-base-card" id="r30-base-card-3">
        <span class="r30-base-title">Bảng kết quả mẫu không cuộn riêng</span>
        <pre class="r30-base-pre" id="r30-base-pre"></pre>
      </div>
    </div>
  </main>
</div>
<script type="application/json" id="r30-problem-data">${problemJson}</script>
<script type="module" src="/harness-controller.mjs"></script>
</body>
</html>`;
}

export function buildControllerModuleSource() {
    return String.raw`
import * as M from '/src/domain/ui-layout/responsive-pane-model.mjs';

const problems = JSON.parse(document.getElementById('r30-problem-data').textContent);
const container = document.getElementById('r30-container');
const workspace = document.getElementById('r30-workspace');
const stmt = document.getElementById('r30-pane-statement');
const editorCol = document.getElementById('r30-pane-editor');
const resultsCol = document.getElementById('r30-pane-results');
const editor = document.getElementById('r30-editor');
const tabsStrip = document.getElementById('r30-mobile-tabs');
const tabButtons = Array.from(tabsStrip.querySelectorAll('button[data-r30-tab]'));
const runbar = document.getElementById('r30-runbar');
const actionCluster = document.getElementById('r30-action-cluster');
const submitBtn = document.getElementById('r30-submit-btn');

const store = { session: M.createPaneSession({ draftText: '', activePane: 'editor' }), editorScrollLeft: 0 };
let paneMinWidths = { statement: 180, editor: 240, results: 170 };
let actionBarMinWidth = 190;
let lastDecision = null;
let currentProblemIndex = 0;

const r2 = (n) => { const v = Math.round((Number(n) + Number.EPSILON) * 100) / 100; return Object.is(v, -0) ? 0 : v; };
const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r2(r.left), top: r2(r.top), right: r2(r.right), bottom: r2(r.bottom), width: r2(r.width), height: r2(r.height) };
};

function measureCh(chCount, fontCss) {
    const span = document.createElement('span');
    span.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;white-space:pre;display:inline-block;';
    span.style.font = fontCss;
    span.textContent = '0'.repeat(chCount);
    document.body.append(span);
    const w = span.getBoundingClientRect().width;
    span.remove();
    return w;
}

function fontOf(el) {
    const cs = getComputedStyle(el);
    return (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' + cs.fontSize + '/' + (cs.lineHeight || '1.4') + ' ' + cs.fontFamily;
}

function measureMinContentWidth(el, { stripSelectors = [] } = {}) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-12000px;top:0;visibility:hidden;pointer-events:none;width:auto;height:auto;';
    const clone = el.cloneNode(true);
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    for (const sel of stripSelectors) clone.querySelectorAll(sel).forEach((n) => n.remove());
    clone.style.width = 'min-content';
    clone.style.minWidth = '0';
    clone.style.maxWidth = 'none';
    clone.style.height = 'auto';
    clone.style.maxHeight = 'none';
    clone.style.overflow = 'visible';
    host.append(clone);
    document.body.append(host);
    void clone.offsetHeight;
    const w = clone.getBoundingClientRect().width;
    host.remove();
    return w;
}

function horizontalExtras(el) {
    const cs = getComputedStyle(el);
    return (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
        + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
}

function measureMinContent() {
    const stmtCloneMin = measureMinContentWidth(document.getElementById('r30-stmt-inner'), { stripSelectors: ['.r30-table-wrap', '.cn-left-tabs'] });
    const stmtProseMin = measureCh(20, fontOf(document.getElementById('r30-stmt-body')));
    const stmtPad = horizontalExtras(stmt);
    const editorMeasure = measureCh(28, fontOf(editor)) + 2;
    const editorToolbarMin = measureMinContentWidth(document.querySelector('.r30-editor-toolbar'), { stripSelectors: [] });
    const resultsBody = document.getElementById('r30-results-body');
    const resultsCloneMin = measureMinContentWidth(resultsBody, { stripSelectors: ['.r30-code-pre'] });
    const resultsReadableMin = measureCh(16, fontOf(resultsBody));

    const prevWrap = actionCluster.style.flexWrap;
    const prevWidth = actionCluster.style.width;
    actionCluster.style.flexWrap = 'nowrap';
    actionCluster.style.width = 'max-content';
    const clusterSingleRow = actionCluster.getBoundingClientRect().width;
    actionCluster.style.flexWrap = prevWrap;
    actionCluster.style.width = prevWidth;

    actionBarMinWidth = r2(clusterSingleRow + horizontalExtras(runbar) + 2);
    paneMinWidths = {
        statement: r2(Math.max(stmtCloneMin, stmtProseMin) + stmtPad + 8),
        editor: r2(Math.max(editorMeasure, editorToolbarMin) + 4),
        results: r2(Math.max(resultsCloneMin, resultsReadableMin) + horizontalExtras(resultsCol) + 8),
    };
    window.__r30MinContentDetail = {
        statementCloneMinContentPx: r2(stmtCloneMin),
        statementProse20ChPx: r2(stmtProseMin),
        editorCode28ChPx: r2(editorMeasure),
        editorToolbarMinContentPx: r2(editorToolbarMin),
        resultsCloneMinContentPx: r2(resultsCloneMin),
        actionClusterSingleRowPx: r2(clusterSingleRow),
        actionBarMinWidthPx: actionBarMinWidth,
        paneMinWidths: { ...paneMinWidths },
    };
    return window.__r30MinContentDetail;
}

function setProblem(index) {
    currentProblemIndex = index;
    const p = problems[index];
    document.getElementById('r30-topbar-problem').textContent = 'Bài #' + p.problemNumber + ' · ' + p.dirName;
    document.getElementById('r30-stmt-title').textContent = p.title;
    document.getElementById('r30-stmt-body').textContent = p.statementVi + '\n\nBài toán kiểm thử sử dụng bảng dữ liệu 20 cột bên dưới để kiểm tra cuộn ngang cục bộ và dòng mã dài.';
    document.getElementById('r30-sample-summary').textContent = 'Sample đầu vào: ' + (p.samples[0]?.input || '').replace(/\n/g, ' | ') + ' -> ' + (p.samples[0]?.expected || '');
    document.getElementById('r30-sample-in').textContent = 'Sample Input:\n' + (p.samples[0]?.input || '');
    document.getElementById('r30-sample-out').textContent = 'Sample Output:\n' + (p.samples[0]?.expected || '');
    document.getElementById('r30-code-pre').textContent = Array.from({ length: 6 }, (_, i) => '// dòng kết quả ' + (i + 1) + ' warehouse_delta_projection extended_identifier_name_' + i + ' = compute_warehouse_totals(input_stream_' + i + ')').join('\n');

    document.getElementById('r30-base-title').textContent = p.title + ' — bố cục 3 cột cố định min-width 320px không thích ứng';
    document.getElementById('r30-base-nowrap').textContent = p.statementVi.replace(/\s+/g, ' ');
    document.getElementById('r30-base-pre').textContent = Array.from({ length: 4 }, (_, i) => 'const extended_variable_' + i + ' = compute_warehouse_totals_with_long_function_name(input_stream_payload_without_wrapping_' + i + ');').join('\n');
    const baseEd = document.getElementById('r30-base-editor');
    baseEd.value = p.starterJs + '\n' + Array.from({ length: 24 }, (_, i) => 'const line_' + i + ' = "' + 'du-lieu-dai-'.repeat(6) + '";').join('\n');

    // Initial draft from real starter code + long unbroken identifier line for local horizontal code scroll.
    const longCodeLine = 'const warehouseAggregationPipelineResult = ' + 'transform_'.repeat(28) + 'warehouses(input);';
    const initialDraft = (p.starterJs + '\n// Bình thường\n' + Array.from({ length: 34 }, (_, i) => 'console.log("dong ' + i + ' — kiểm thử cuộn dọc");').join('\n') + '\n' + longCodeLine + '\n').slice(0, 12000);
    store.session = M.reducePaneSession(store.session, { type: 'input', text: initialDraft });
    editor.value = store.session.lastRenderedEditorText;
    store.session = M.reducePaneSession(store.session, { type: 'input', text: editor.value });
}

function paneVisible(el) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}

function captureScrolls() {
    if (paneVisible(stmt)) store.session = M.reducePaneSession(store.session, { type: 'set-scroll', pane: 'statement', scrollTop: stmt.scrollTop });
    if (paneVisible(editor)) {
        store.session = M.reducePaneSession(store.session, { type: 'set-scroll', pane: 'editor', scrollTop: editor.scrollTop });
        store.editorScrollLeft = editor.scrollLeft;
    }
    if (paneVisible(resultsCol)) store.session = M.reducePaneSession(store.session, { type: 'set-scroll', pane: 'results', scrollTop: document.getElementById('r30-results-body').scrollTop });
}
function restoreScrolls() {
    const sc = store.session.scroll;
    const resultsBody = document.getElementById('r30-results-body');
    if (paneVisible(stmt)) stmt.scrollTop = sc.statement;
    if (paneVisible(editor)) {
        editor.scrollTop = sc.editor;
        editor.scrollLeft = store.editorScrollLeft;
    }
    if (paneVisible(resultsCol)) resultsBody.scrollTop = sc.results;
}

function applyDomMode() {
    const s = store.session;
    container.dataset.r30Layout = s.layoutMode;
    workspace.dataset.r30Layout = s.layoutMode;
    workspace.dataset.r30ActivePane = s.activePane;
    if (s.layoutMode === 'tabs') workspace.dataset.panel = s.activePane;
    else workspace.removeAttribute('data-panel');
    for (const b of tabButtons) {
        const on = b.dataset.r30Tab === s.activePane;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
}

function syncLayout({ captureScroll = false } = {}) {
    if (captureScroll) captureScrolls();
    const wsRect = workspace.getBoundingClientRect();
    const wsCs = getComputedStyle(workspace);
    const padX = (parseFloat(wsCs.paddingLeft) || 0) + (parseFloat(wsCs.paddingRight) || 0);
    const availableWidth = r2(wsRect.width - padX);
    const decision = M.decidePaneLayout({ availableWidth, paneMinWidths, actionBarMinWidth, gapPx: 8 });
    lastDecision = decision;
    store.session = M.reducePaneSession(store.session, { type: 'set-layout', mode: decision.mode });
    applyDomMode();
    void workspace.offsetHeight;
    restoreScrolls();
    return decision;
}

function selectPane(pane) {
    captureScrolls();
    store.session = M.reducePaneSession(store.session, { type: 'select-pane', pane });
    syncLayout({ captureScroll: false });
    return store.session.activePane;
}

function showHarness(which) {
    const isBase = which === 'baseline';
    document.getElementById('r30-after-shell').style.display = isBase ? 'none' : 'block';
    document.getElementById('r30-baseline').style.display = isBase ? 'block' : 'none';
    document.getElementById('r30-app').dataset.r30Show = which;
}

for (const b of tabButtons) b.addEventListener('click', () => selectPane(b.dataset.r30Tab));
editor.addEventListener('input', () => {
    store.session = M.reducePaneSession(store.session, { type: 'input', text: editor.value });
});

function ensureActionVisible(keyboardTopPx) {
    const sc = store.session;
    if (sc.layoutMode === 'tabs' && sc.activePane !== 'editor') selectPane('editor');
    editor.focus({ preventScroll: true });
    void editor.offsetHeight;
    let r = submitBtn.getBoundingClientRect();
    if (r.bottom > keyboardTopPx - 12) {
        window.scrollBy(0, r.bottom - (keyboardTopPx - 12));
    }
    r = submitBtn.getBoundingClientRect();
    if (r.top < 6) window.scrollBy(0, r.top - 8);
    void editor.offsetHeight;
    return rectOf(submitBtn);
}

window.__r30Ctrl = {
    store,
    get decision() { return lastDecision; },
    get minContent() { return { paneMinWidths: { ...paneMinWidths }, actionBarMinWidth }; },
    measureMinContent,
    setProblem,
    syncLayout,
    selectPane,
    showHarness,
    captureScrolls,
    ensureActionVisible,
    setDraftModelText(text) {
        store.session = M.reducePaneSession(store.session, { type: 'input', text });
        editor.value = store.session.lastRenderedEditorText;
        return { modelText: store.session.draftText, textareaValue: editor.value };
    },
};

window.__r30Measure = function measurePage({ scope = 'after', keyboardTopPx = null, withSvgBoxes = true } = {}) {
    const after = scope === 'after';
    const rootEl = after ? document.getElementById('r30-after-shell') : document.getElementById('r30-baseline');
    const doc = document.documentElement;
    const innerWidth = window.innerWidth;
    const innerHeight = window.innerHeight;
    const vv = window.visualViewport;
    const visualViewport = vv
        ? { width: r2(vv.width), height: r2(vv.height), offsetLeft: r2(vv.offsetLeft), offsetTop: r2(vv.offsetTop), pageTop: r2(vv.pageTop), scale: r2(vv.scale) }
        : null;

    const safeColor = (value, fallback) => {
        const s = String(value || '').trim();
        return (/^rgba?\(/.test(s) || /^#[0-9a-f]{3,8}$/i.test(s)) && !/rgba\(0, 0, 0, 0\)/.test(s) ? s : fallback;
    };

    const cssPath = (el) => {
        if (el.id) return '#' + el.id;
        const parts = [];
        let cur = el;
        let depth = 0;
        while (cur && cur !== rootEl && depth < 4) {
            let seg = cur.tagName.toLowerCase();
            const cls = (cur.getAttribute('class') || '').split(/\s+/).filter(Boolean)[0];
            if (cls && !cls.startsWith('r30-')) seg += '.' + cls;
            const parent = cur.parentElement;
            if (parent) {
                const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
                if (same.length > 1) seg += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
            }
            parts.unshift(seg);
            cur = parent;
            depth += 1;
        }
        return parts.join(' > ');
    };

    const insideInternalScrollX = (el) => {
        let anc = el.parentElement;
        while (anc && rootEl.contains(anc)) {
            const cs = getComputedStyle(anc);
            if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && anc.scrollWidth > anc.clientWidth + 1) return true;
            anc = anc.parentElement;
        }
        return false;
    };

    const elements = [];
    const allEls = Array.from(rootEl.querySelectorAll('*'));
    for (const el of allEls) {
        const tag = el.tagName.toLowerCase();
        if (['script', 'style', 'link', 'meta', 'title'].includes(tag)) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 && r.height <= 0) continue;
        elements.push({
            selector: cssPath(el),
            label: el.id || (tag + (el.getAttribute('data-action') ? '[' + el.getAttribute('data-action') + ']' : '')),
            tag,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
            visible: true,
            isAction: tag === 'button' || tag === 'select' || el.getAttribute('role') === 'tab',
            isPrimaryAction: el.id === (after ? 'r30-submit-btn' : 'r30-base-submit-btn'),
            insideScrollableX: insideInternalScrollX(el),
        });
    }

    const clipResult = M.findClippedElements({ viewportWidth: innerWidth, elements, keyboardTopPx });
    const clippedSelectors = new Set(clipResult.clipped.map((c) => c.selector));

    const panes = after
        ? [
            { id: 'statement', el: stmt },
            { id: 'editor', el: editorCol },
            { id: 'results', el: resultsCol },
        ]
        : [1, 2, 3].map((i) => ({ id: 'base-' + i, el: document.getElementById('r30-base-card-' + i) }));

    const paneInfo = panes.map((p) => ({
        id: p.id,
        display: getComputedStyle(p.el).display,
        visible: paneVisible(p.el),
        rect: rectOf(p.el),
    }));
    const visiblePanes = paneInfo.filter((p) => p.visible);
    const minTop = visiblePanes.length ? Math.min(...visiblePanes.map((p) => p.rect.top)) : 0;
    const topRowCount = visiblePanes.filter((p) => Math.abs(p.rect.top - minTop) <= 4 && p.rect.right > 0 && p.rect.left < innerWidth).length;

    const tw = after ? document.getElementById('r30-table-wrap') : document.getElementById('r30-base-table');
    const twWrap = after ? tw : document.getElementById('r30-base-table-host');
    const twCs = getComputedStyle(twWrap);
    const tableScroll = {
        wrapperSelector: after ? '#r30-table-wrap' : '#r30-base-table-host',
        overflowX: twCs.overflowX,
        scrollWidth: twWrap.scrollWidth,
        clientWidth: twWrap.clientWidth,
        tableRectRight: r2((after ? tw : document.getElementById('r30-base-table')).getBoundingClientRect().right),
        tableLocalScroll: ['auto', 'scroll'].includes(twCs.overflowX) && twWrap.scrollWidth > twWrap.clientWidth,
    };

    const edTarget = after ? editor : document.getElementById('r30-base-editor');
    const edCs = getComputedStyle(edTarget);
    const codeScroll = {
        selector: after ? '#r30-editor' : '#r30-base-editor',
        overflowX: edCs.overflowX,
        whiteSpace: edCs.whiteSpace,
        scrollWidth: edTarget.scrollWidth,
        clientWidth: edTarget.clientWidth,
        scrollsHorizontally: ['auto', 'scroll'].includes(edCs.overflowX) && edTarget.scrollWidth > edTarget.clientWidth,
    };
    const codePre = after ? document.getElementById('r30-code-pre') : document.getElementById('r30-base-pre');
    const codePreCs = getComputedStyle(codePre);
    const codePreScroll = {
        overflowX: codePreCs.overflowX,
        whiteSpace: codePreCs.whiteSpace,
        scrollWidth: codePre.scrollWidth,
        clientWidth: codePre.clientWidth,
        scrollsHorizontally: ['auto', 'scroll'].includes(codePreCs.overflowX) && codePre.scrollWidth > codePre.clientWidth,
    };

    const proseSource = after ? document.getElementById('r30-stmt-body') : document.getElementById('r30-base-nowrap');
    const proseCs = getComputedStyle(proseSource);
    const stmtLiveVisible = after ? paneVisible(stmt) : true;
    const stmtCs = getComputedStyle(stmt);
    const targetProseWidth = after
        ? r2(stmtLiveVisible ? proseSource.clientWidth : workspace.getBoundingClientRect().width - (parseFloat(stmtCs.paddingLeft) || 0) - (parseFloat(stmtCs.paddingRight) || 0) - 4)
        : r2(proseSource.clientWidth);
    const measureHost = document.createElement('div');
    measureHost.style.cssText = 'position:fixed;left:-12000px;top:0;visibility:hidden;pointer-events:none;';
    measureHost.style.width = Math.max(40, targetProseWidth) + 'px';
    const mirror = document.createElement('div');
    mirror.style.whiteSpace = proseCs.whiteSpace;
    mirror.style.overflowWrap = proseCs.overflowWrap;
    mirror.style.wordBreak = proseCs.wordBreak;
    mirror.style.fontFamily = proseCs.fontFamily;
    mirror.style.fontSize = proseCs.fontSize;
    mirror.style.lineHeight = proseCs.lineHeight;
    mirror.textContent = proseSource.textContent;
    measureHost.append(mirror);
    document.body.append(measureHost);
    const range = document.createRange();
    range.selectNodeContents(mirror);
    const rectTops = Array.from(range.getClientRects()).map((r) => r2(r.top)).sort((a, b) => a - b);
    const distinctTops = [];
    for (const t of rectTops) {
        if (!distinctTops.length || Math.abs(t - distinctTops[distinctTops.length - 1]) > 2) distinctTops.push(t);
    }
    range.detach();
    measureHost.remove();
    const lineBreaks = {
        proseSelector: after ? '#r30-stmt-body' : '#r30-base-nowrap',
        statementLiveVisible: stmtLiveVisible,
        proseContentWidthPx: r2(targetProseWidth),
        whiteSpace: proseCs.whiteSpace,
        overflowWrap: proseCs.overflowWrap,
        lineBoxCount: Math.max(1, distinctTops.length),
    };

    const submitEl = after ? submitBtn : document.getElementById('r30-base-submit-btn');
    const submitRect = rectOf(submitEl);
    const submitHorizontallyInViewport = submitRect.left >= -0.5 && submitRect.right <= innerWidth + 0.5;
    const submitVerticallyInViewport = submitRect.top >= -0.5 && submitRect.bottom <= innerHeight + 0.5;
    const submitAboveKeyboard = keyboardTopPx === null ? null : submitRect.bottom <= keyboardTopPx;
    const runButtons = Array.from(rootEl.querySelectorAll('button')).filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(b).display !== 'none' && (after ? b.closest('#r30-runbar') || b.closest('#r30-mobile-tabs') : b.closest('#r30-base-runbar'));
    });
    const actionButtonsInViewport = runButtons.filter((b) => {
        const r = b.getBoundingClientRect();
        return r.left >= -0.5 && r.right <= innerWidth + 0.5;
    }).length;

    const workspaceMode = after ? workspace.dataset.r30Layout : 'baseline-fixed-3col';
    const mobileTabsDisplay = after ? getComputedStyle(tabsStrip).display : 'none';
    const gridTemplateColumns = after ? getComputedStyle(workspace).gridTemplateColumns : getComputedStyle(rootEl.querySelector('.r30-base-grid')).gridTemplateColumns;

    const averageUnitPx = (() => {
        const cs = getComputedStyle(proseSource);
        const span = document.createElement('span');
        span.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;white-space:pre;display:inline-block;font-family:' + cs.fontFamily + ';font-size:' + cs.fontSize + ';font-weight:' + cs.fontWeight;
        span.textContent = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz';
        document.body.append(span);
        const w = span.getBoundingClientRect().width / 52;
        span.remove();
        return r2(w);
    })();

    const longTokenEl = after ? document.getElementById('r30-long-token-probe') : null;
    const wrapProbe = after ? (() => {
        const unbrokenToken = 'warehouse_id__' + '9'.repeat(110);
        const unitW = averageUnitPx;
        const narrowR = M.evaluateSoftWrap({ text: pTextForWrap(), maxWidthPx: Math.max(60, lineBreaks.proseContentWidthPx), unitWidthPx: unitW, breakLongTokens: true });
        const allowR = M.evaluateSoftWrap({ text: unbrokenToken, maxWidthPx: Math.max(60, lineBreaks.proseContentWidthPx), unitWidthPx: unitW, breakLongTokens: true });
        const noBreakR = M.evaluateSoftWrap({ text: unbrokenToken, maxWidthPx: Math.max(60, lineBreaks.proseContentWidthPx), unitWidthPx: unitW, breakLongTokens: false });
        return {
            narrowParagraph: { unitBudgetPerLine: narrowR.unitBudgetPerLine, lineCount: narrowR.lineCount, softWrapBreakCount: narrowR.softWrapBreakCount, overflowLineCount: narrowR.overflowLineCount, allLinesWithinBudget: narrowR.allLinesWithinBudget },
            longTokenAllowBreak: { lineCount: allowR.lineCount, overflowLineCount: allowR.overflowLineCount, allLinesWithinBudget: allowR.allLinesWithinBudget },
            longTokenNoBreak: { lineCount: noBreakR.lineCount, overflowLineCount: noBreakR.overflowLineCount, allLinesWithinBudget: noBreakR.allLinesWithinBudget },
        };
    })() : null;

    // Pure content-width line-break curve: identical text & font, only available width varies.
    const lineBreakWidthCurve = after ? (() => {
        const widths = [800, 640, 480, 360, 280, 220];
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-12000px;top:0;visibility:hidden;pointer-events:none;';
        document.body.append(host);
        const out = widths.map((w) => {
            host.style.width = w + 'px';
            const div = document.createElement('div');
            div.style.whiteSpace = proseCs.whiteSpace;
            div.style.overflowWrap = proseCs.overflowWrap;
            div.style.fontFamily = proseCs.fontFamily;
            div.style.fontSize = proseCs.fontSize;
            div.style.lineHeight = proseCs.lineHeight;
            div.textContent = proseSource.textContent;
            host.append(div);
            void div.offsetHeight;
            const rg = document.createRange();
            rg.selectNodeContents(div);
            const tops = Array.from(rg.getClientRects()).map((r) => r2(r.top)).sort((a, b) => a - b);
            const uniq = [];
            for (const t of tops) { if (!uniq.length || Math.abs(t - uniq[uniq.length - 1]) > 2) uniq.push(t); }
            rg.detach();
            div.remove();
            return { contentWidthPx: w, lineBoxCount: Math.max(1, uniq.length) };
        });
        host.remove();
        return out;
    })() : null;

    function pTextForWrap() {
        return document.getElementById('r30-stmt-body').textContent.slice(0, 240);
    }

    let svgBoxes = [];
    if (withSvgBoxes) {
        const wanted = after
            ? [
                [stmt, 'Đề bài', false],
                [editorCol, 'Soạn code', false],
                [resultsCol, 'Kết quả', false],
                [twWrap, 'Bảng 20 cột', false],
                [runbar, 'Runbar', false],
                [submitBtn, 'Nộp bài', true],
            ]
            : [
                [document.getElementById('r30-base-card-1'), 'Đề bài cố định', false],
                [document.getElementById('r30-base-card-2'), 'Editor 320px', false],
                [document.getElementById('r30-base-card-3'), 'Console', false],
                [document.getElementById('r30-base-table'), 'Bảng 20 cột', false],
                [document.getElementById('r30-base-runbar'), 'Runbar nowrap', false],
                [submitEl, 'Nộp bài', true],
            ];
        for (const [el, shortLabel, isPri] of wanted) {
            const r = el.getBoundingClientRect();
            if (r.width <= 0 && r.height <= 0) continue;
            const cs = getComputedStyle(el);
            const bad = isPri ? (!submitHorizontallyInViewport || submitAboveKeyboard === false) : (r.right > innerWidth + 0.5 || r.left < -0.5);
            svgBoxes.push({
                shortLabel,
                x: r2(r.left),
                y: r2(r.top),
                width: r2(r.width),
                height: r2(r.height),
                bg: isPri ? (bad ? '#fecaca' : '#ccfbf1') : safeColor(cs.backgroundColor, '#e2e8f0'),
                stroke: bad ? '#dc2626' : (isPri ? '#0f766e' : '#64748b'),
                textColor: bad ? '#991b1b' : '#0f172a',
                highlight: isPri,
            });
        }
    }

    return {
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        layoutMode: workspaceMode,
        activePane: after ? store.session.activePane : null,
        decision: after && lastDecision ? lastDecision : null,
        scrollWidth: doc.scrollWidth,
        clientWidth: doc.clientWidth,
        overflowPx: Math.max(0, r2(doc.scrollWidth - doc.clientWidth)),
        noPageHorizontalOverflow: doc.scrollWidth <= doc.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        visualViewport,
        mobileTabsDisplay,
        gridTemplateColumns,
        visiblePaneCount: visiblePanes.length,
        topRowColumnCount: topRowCount,
        panes: paneInfo,
        tableScroll,
        codeScroll,
        codePreScroll,
        lineBreaks,
        lineBreakWidthCurve,
        wrapProbe,
        averageUnitAdvancePx: averageUnitPx,
        submit: {
            rect: submitRect,
            horizontallyInViewport: submitHorizontallyInViewport,
            verticallyInViewport: submitVerticallyInViewport,
            aboveKeyboard: submitAboveKeyboard,
            ok: submitHorizontallyInViewport && (submitAboveKeyboard !== false),
        },
        actionButtons: {
            visibleInScope: runButtons.length,
            horizontallyInViewport: actionButtonsInViewport,
        },
        clippedCount: clipResult.clippedCount,
        clippedActionCount: clipResult.clipped.filter((c) => c.isAction).length,
        clipped: clipResult.clipped,
        excludedInsideInternalScrollCount: clipResult.excludedInsideInternalScrollCount,
        keyboardCoveredActionCount: clipResult.keyboardCoveredActions.length,
        keyboardCoveredActions: clipResult.keyboardCoveredActions,
        statementHorizontalOverflowPx: after ? Math.max(0, r2(stmt.scrollWidth - stmt.clientWidth)) : null,
        svgBoxes,
    };
};

// Keep a reference to model evaluator on window for wrap cross-checks.
window.__r30Model = M;
window.__r30Ready = true;
`;
}

const SWEEP_HEIGHTS = Object.freeze({ 1920: 1080, 1366: 900, 1280: 860, 1024: 768, 900: 720, 768: 1024, 640: 900, 390: 844, 360: 780, 320: 640 });

function pickCompactSweep(m) {
    return {
        layoutMode: m.layoutMode,
        activePane: m.activePane,
        scrollWidth: m.scrollWidth,
        clientWidth: m.clientWidth,
        viewportWidth: m.viewportWidth,
        viewportHeight: m.viewportHeight,
        noPageHorizontalOverflow: m.noPageHorizontalOverflow,
        visiblePaneCount: m.visiblePaneCount,
        topRowColumnCount: m.topRowColumnCount,
        mobileTabsDisplay: m.mobileTabsDisplay,
        gridTemplateColumns: m.gridTemplateColumns,
        tableLocalScroll: m.tableScroll.tableLocalScroll,
        tableOverflowX: m.tableScroll.overflowX,
        tableScrollWidth: m.tableScroll.scrollWidth,
        tableClientWidth: m.tableScroll.clientWidth,
        tableRectRight: m.tableScroll.tableRectRight,
        tableScrollMeasuredInStatementTab: Boolean(m.tableScrollMeasuredInStatementTab),
        codeScrollsHorizontally: m.codeScroll.scrollsHorizontally,
        codeScrollWidth: m.codeScroll.scrollWidth,
        codeClientWidth: m.codeScroll.clientWidth,
        codePreScrollsHorizontally: m.codePreScroll.scrollsHorizontally,
        statementHorizontalOverflowPx: m.statementHorizontalOverflowPx,
        submitHorizontallyInViewport: m.submit.horizontallyInViewport,
        submitOk: m.submit.ok,
        submitRect: m.submit.rect,
        clippedCount: m.clippedCount,
        clippedActionCount: m.clippedActionCount,
        clipped: m.clipped.map((c) => ({ selector: c.selector, reason: c.reason, left: c.left, right: c.right, overflowPx: c.overflowPx, isAction: c.isAction })),
        excludedInsideInternalScrollCount: m.excludedInsideInternalScrollCount,
        lineBoxCount: m.lineBreaks.lineBoxCount,
        proseContentWidthPx: m.lineBreaks.proseContentWidthPx,
        whiteSpace: m.lineBreaks.whiteSpace,
        overflowWrap: m.lineBreaks.overflowWrap,
        wrapProbe: m.wrapProbe,
        lineBreakWidthCurve: m.lineBreakWidthCurve,
    };
}

async function wireContext(context, rootDir, servedSet, externalCounter) {
    const html = buildHarnessHtml(loadProblemFixtures(rootDir));
    const controllerJs = buildControllerModuleSource();
    const webRoot = join(rootDir, 'apps/web');
    await context.route('**/*', async (route) => {
        const reqUrl = new URL(route.request().url());
        if (reqUrl.origin !== VIRTUAL_ORIGIN) {
            externalCounter.count += 1;
            await route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' });
            return;
        }
        const pathname = decodeURIComponent(reqUrl.pathname);
        if (pathname === '/studio') {
            await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html, headers: { 'Cache-Control': 'no-store' } });
            return;
        }
        if (pathname === '/harness-controller.mjs') {
            servedSet.add('infra/release/responsive-phase30-audit.mjs#harness-controller');
            await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: controllerJs, headers: { 'Cache-Control': 'no-store' } });
            return;
        }
        if (pathname === '/src/domain/ui-layout/responsive-pane-model.mjs') {
            const modelRel = 'tests/spec-models/domain/ui-layout/responsive-pane-model.mjs';
            const body = readFileSync(join(rootDir, modelRel));
            servedSet.add(modelRel);
            await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body, headers: { 'Cache-Control': 'no-store' } });
            return;
        }
        const rel = normalize(pathname.replace(/^\/+/, ''));
        if (rel.startsWith('..') || !pathname.startsWith('/src/')) {
            await route.fulfill({ status: 404, body: 'not found' });
            return;
        }
        const filePath = join(webRoot, rel);
        if (!filePath.startsWith(webRoot)) {
            await route.fulfill({ status: 403, body: 'forbidden' });
            return;
        }
        try {
            const body = readFileSync(filePath);
            servedSet.add('apps/web/' + rel.replace(/\\/g, '/'));
            await route.fulfill({ status: 200, contentType: MIME[extname(filePath)] || 'application/octet-stream', body, headers: { 'Cache-Control': 'no-store' } });
        } catch {
            await route.fulfill({ status: 404, body: 'not found' });
        }
    });
}

async function openHarnessPage(context, pageErrors) {
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
    await page.goto(HARNESS_URL, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__r30Ready === true, null, { timeout: 20000 });
    const cssReady = await page.evaluate(() => {
        const sheets = Array.from(document.styleSheets).filter((s) => s.href !== null);
        return sheets.length === 2 && sheets.every((s) => {
            try { return s.cssRules && s.cssRules.length > 0; } catch { return false; }
        });
    });
    assert.ok(cssReady, 'clean stylesheets tokens.css + layout.css loaded over virtual origin');
    await page.evaluate(() => {
        window.__r30OriginalStore = window.__r30Ctrl.store;
        window.__r30Ctrl.setProblem(0);
        window.__r30Ctrl.measureMinContent();
        window.__r30Ctrl.syncLayout();
    });
    return page;
}

const RESET_VISUAL_FN = `(() => {
    document.documentElement.style.zoom = '';
    document.documentElement.style.fontSize = '';
    document.getElementById('r30-container').style.width = '';
    window.scrollTo(0, 0);
})()`;

export async function runAudit({ rootDir = REPO_ROOT, browser: externalBrowser = null, screenshotDir = null } = {}) {
    const problems = loadProblemFixtures(rootDir);
    const browser = externalBrowser || (await launchAuditBrowser());
    const ownBrowser = !externalBrowser;
    const servedSet = new Set();
    const externalCounter = { count: 0 };
    const pageErrors = [];
    const shots = [];

    const shoot = async (page, name) => {
        if (!screenshotDir) return;
        mkdirSync(screenshotDir, { recursive: true });
        const abs = join(screenshotDir, name);
        await page.screenshot({ path: abs, fullPage: false });
        const buf = readFileSync(abs);
        shots.push({ name, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') });
    };

    try {
        const context = await browser.newContext({
            viewport: { width: 1440, height: 900 },
            reducedMotion: 'reduce',
            locale: 'vi-VN',
            deviceScaleFactor: 1,
            serviceWorkers: 'block',
        });
        await wireContext(context, rootDir, servedSet, externalCounter);
        const page = await openHarnessPage(context, pageErrors);

        await page.setViewportSize({ width: 1440, height: 900 });
        const shippedCss = await page.evaluate(() => {
            const tw = getComputedStyle(document.getElementById('r30-table-wrap'));
            const btn = getComputedStyle(document.getElementById('r30-submit-btn'));
            const ed = getComputedStyle(document.getElementById('r30-editor'));
            return {
                linkedStylesheets: Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => l.getAttribute('href')),
                tableWrapOverflowXFromShippedCatalogCss: tw.overflowX,
                submitButtonBackgroundFromShippedWorkspaceCss: btn.backgroundColor,
                editorWhiteSpaceFromShippedWorkspaceCss: ed.whiteSpace,
                editorOverflowXFromShippedWorkspaceCss: ed.overflowX,
            };
        });

        // Container-space breakpoints: window held wide at 1440px while container shrinks.
        await page.evaluate(RESET_VISUAL_FN);
        const minContentDetail = await page.evaluate(() => window.__r30Ctrl.measureMinContent());
        const containerRows = [];
        for (const cw of CONTAINER_WIDTHS) {
            const row = await page.evaluate((w) => {
                document.getElementById('r30-container').style.width = w + 'px';
                const decision = window.__r30Ctrl.syncLayout();
                const m = window.__r30Measure({ scope: 'after', withSvgBoxes: false });
                const matchesModel = m.layoutMode === decision.mode
                    && (decision.mode === 'three-columns' ? m.topRowColumnCount === 3 : decision.mode === 'two-columns' ? m.topRowColumnCount === 2 : (m.topRowColumnCount === 1 && m.visiblePaneCount === 1 && m.mobileTabsDisplay === 'flex'));
                return {
                    containerStyleWidthPx: w,
                    windowInnerWidthPx: m.viewportWidth,
                    availableWidthPx: decision.availableWidth,
                    mode: m.layoutMode,
                    expectedColumnCount: decision.columnCount,
                    topRowColumnCount: m.topRowColumnCount,
                    visiblePaneCount: m.visiblePaneCount,
                    mobileTabsDisplay: m.mobileTabsDisplay,
                    noPageHorizontalOverflow: m.noPageHorizontalOverflow,
                    matchesModel,
                };
            }, cw);
            containerRows.push(row);
        }
        await page.evaluate(() => {
            document.getElementById('r30-container').style.width = '';
            window.__r30Ctrl.syncLayout();
        });
        const observedModes = [...new Set(containerRows.map((r) => r.mode))].sort();
        const containerSpace = {
            windowViewportHeldAt: { width: 1440, height: 900 },
            minContentMeasurement: minContentDetail,
            minDecisionThresholds: await page.evaluate(() => {
                const mc = window.__r30Ctrl.minContent;
                const d = window.__r30Model.decidePaneLayout({ availableWidth: 0, paneMinWidths: mc.paneMinWidths, actionBarMinWidth: mc.actionBarMinWidth, gapPx: 8 });
                return { threeColumnMinWidth: d.threeColumnMinWidth, twoColumnMinWidth: d.twoColumnMinWidth, effectiveEditorMinWidth: d.effectiveEditorMinWidth };
            }),
            rows: containerRows,
            observedModes,
            allModesCovered: ['tabs', 'three-columns', 'two-columns'].every((m) => observedModes.includes(m)),
            allMatchModel: containerRows.every((r) => r.matchesModel && r.noPageHorizontalOverflow && r.windowInnerWidthPx === 1440),
        };

        // Viewport sweep 1920 -> 320 CSS px.
        const sweepRows = [];
        for (const w of SWEEP_WIDTHS) {
            await page.setViewportSize({ width: w, height: SWEEP_HEIGHTS[w] });
            const m = await page.evaluate(() => {
                window.scrollTo(0, 0);
                window.__r30Ctrl.syncLayout();
                return window.__r30Measure({ scope: 'after', withSvgBoxes: false });
            });
            if (m.layoutMode === 'tabs') {
                const tabMeasure = await page.evaluate(() => {
                    const prev = window.__r30Ctrl.store.session.activePane;
                    window.__r30Ctrl.selectPane('statement');
                    const mStmt = window.__r30Measure({ scope: 'after', withSvgBoxes: false });
                    window.__r30Ctrl.selectPane(prev);
                    return { tableScroll: mStmt.tableScroll, statementHorizontalOverflowPx: mStmt.statementHorizontalOverflowPx, excludedCount: mStmt.excludedInsideInternalScrollCount };
                });
                m.tableScroll = tabMeasure.tableScroll;
                m.statementHorizontalOverflowPx = tabMeasure.statementHorizontalOverflowPx;
                m.excludedInsideInternalScrollCount = tabMeasure.excludedCount;
                m.tableScrollMeasuredInStatementTab = true;
            }
            sweepRows.push({ width: w, ...pickCompactSweep(m) });
        }
        const widthCurve = sweepRows[0].lineBreakWidthCurve;
        const curveCounts = widthCurve.map((c) => c.lineBoxCount);
        let curveMonotonic = true;
        for (let i = 1; i < curveCounts.length; i += 1) {
            if (curveCounts[i] < curveCounts[i - 1]) curveMonotonic = false;
        }
        const line320 = sweepRows.find((r) => r.width === 320).lineBoxCount;
        const line1920 = sweepRows.find((r) => r.width === 1920).lineBoxCount;
        const viewportSweep = {
            direction: '1920 -> 320',
            widths: [...SWEEP_WIDTHS],
            rows: sweepRows,
            allNoPageOverflow: sweepRows.every((r) => r.noPageHorizontalOverflow),
            allTableLocalScroll: sweepRows.every((r) => r.tableLocalScroll),
            allCodeLocalScroll: sweepRows.every((r) => r.codeScrollsHorizontally),
            allCodePreLocalScroll: sweepRows.every((r) => r.codePreScrollsHorizontally),
            allStatementNoHorizontalOverflow: sweepRows.every((r) => r.statementHorizontalOverflowPx === 0),
            allSubmitHorizontallyInViewport: sweepRows.every((r) => r.submitHorizontallyInViewport),
            allZeroClippedElements: sweepRows.every((r) => r.clippedCount === 0),
            minExcludedInsideInternalScrollCount: Math.min(...sweepRows.map((r) => r.excludedInsideInternalScrollCount)),
            lineBreakReflow: {
                fixedFontContentWidthCurve: widthCurve,
                lineCountAt1920Sweep: line1920,
                lineCountAt320Sweep: line320,
                growsWhenContentNarrower: widthCurve[0].lineBoxCount < widthCurve[widthCurve.length - 1].lineBoxCount,
                monotonicNonDecreasingAsWidthShrinks: curveMonotonic,
                wrapProbeAllBudgetsWithinLimit: sweepRows.every((r) => r.wrapProbe.narrowParagraph.allLinesWithinBudget && r.wrapProbe.longTokenAllowBreak.allLinesWithinBudget),
                longTokenWithoutBreakOverflowsAcrossSweep: sweepRows.every((r) => r.wrapProbe.longTokenNoBreak.overflowLineCount > 0),
            },
        };

        // Orientation changes (phone & tablet portrait <-> landscape).
        const orientationPairs = [
            { label: 'phone-portrait-390x844', vp: { width: 390, height: 844 } },
            { label: 'phone-landscape-844x390', vp: { width: 844, height: 390 } },
            { label: 'phone-portrait-back-390x844', vp: { width: 390, height: 844 } },
            { label: 'tablet-portrait-768x1024', vp: { width: 768, height: 1024 } },
            { label: 'tablet-landscape-1024x768', vp: { width: 1024, height: 768 } },
            { label: 'tablet-portrait-back-768x1024', vp: { width: 768, height: 1024 } },
        ];
        const orientationRows = [];
        for (const pair of orientationPairs) {
            await page.setViewportSize(pair.vp);
            const m = await page.evaluate(() => {
                window.scrollTo(0, 0);
                window.__r30Ctrl.syncLayout();
                return window.__r30Measure({ scope: 'after', withSvgBoxes: false });
            });
            orientationRows.push({
                label: pair.label,
                width: pair.vp.width,
                height: pair.vp.height,
                orientation: pair.vp.width > pair.vp.height ? 'landscape' : 'portrait',
                layoutMode: m.layoutMode,
                topRowColumnCount: m.topRowColumnCount,
                visiblePaneCount: m.visiblePaneCount,
                mobileTabsDisplay: m.mobileTabsDisplay,
                noPageHorizontalOverflow: m.noPageHorizontalOverflow,
                submitHorizontallyInViewport: m.submit.horizontallyInViewport,
                clippedCount: m.clippedCount,
            });
        }
        const orientation = {
            rotationMethod: 'Playwright page.setViewportSize across portrait/landscape pairs with live pane controller re-run',
            rows: orientationRows,
            allPass: orientationRows.every((r) => r.noPageHorizontalOverflow && r.submitHorizontallyInViewport && r.clippedCount === 0),
        };

        // Zoom 200% methods: CSS zoom=2 (reflow), root font-size 200% (text zoom), CDP pageScaleFactor=2, and DPR=2 context.
        const zoomRows = [];
        for (const mode of ['css-zoom-200', 'root-font-200']) {
            for (const width of [1280, 768, 390, 320]) {
                await page.setViewportSize({ width, height: 860 });
                const m = await page.evaluate(({ mode: zmode }) => {
                    window.scrollTo(0, 0);
                    document.documentElement.style.zoom = zmode === 'css-zoom-200' ? '2' : '';
                    document.documentElement.style.fontSize = zmode === 'root-font-200' ? '200%' : '';
                    window.__r30Ctrl.syncLayout();
                    return window.__r30Measure({ scope: 'after', withSvgBoxes: false });
                }, { mode });
                zoomRows.push({
                    mode,
                    requestedWidthPx: width,
                    innerWidthPx: m.viewportWidth,
                    scrollWidth: m.scrollWidth,
                    clientWidth: m.clientWidth,
                    layoutMode: m.layoutMode,
                    noPageHorizontalOverflow: m.noPageHorizontalOverflow,
                    submitHorizontallyInViewport: m.submit.horizontallyInViewport,
                    submitRect: m.submit.rect,
                    clippedCount: m.clippedCount,
                    visualViewport: m.visualViewport,
                    pass: m.noPageHorizontalOverflow && m.submit.horizontallyInViewport && m.clippedCount === 0,
                });
                await page.evaluate(() => { document.documentElement.style.zoom = ''; document.documentElement.style.fontSize = ''; });
            }
        }
        const cdpContext = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
        await wireContext(cdpContext, rootDir, servedSet, externalCounter);
        const cdpPage = await openHarnessPage(cdpContext, pageErrors);
        const cdpSession = await cdpContext.newCDPSession(cdpPage);
        const cdpScaleRows = [];
        for (const width of [1280, 768, 320]) {
            await cdpPage.setViewportSize({ width, height: 860 });
            await cdpPage.evaluate(() => { window.scrollTo(0, 0); window.__r30Ctrl.syncLayout(); });
            await cdpSession.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
            await cdpPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            const box = await cdpPage.evaluate(() => ({
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
                innerWidth: window.innerWidth,
                visualScale: Math.round((window.visualViewport?.scale ?? 1) * 100) / 100,
                visualWidth: Math.round((window.visualViewport?.width ?? window.innerWidth) * 100) / 100,
            }));
            cdpScaleRows.push({
                width,
                ...box,
                scaleIs200Percent: Math.abs(box.visualScale - 2) < 0.01,
                noPageHorizontalOverflow: box.scrollWidth <= box.clientWidth && box.scrollWidth <= box.innerWidth,
            });
            await cdpSession.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
        }
        await cdpContext.close();

        const dprContext = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
        await wireContext(dprContext, rootDir, servedSet, externalCounter);
        const dprPage = await openHarnessPage(dprContext, pageErrors);
        const dpr2 = await dprPage.evaluate(() => {
            window.__r30Ctrl.syncLayout();
            const m = window.__r30Measure({ scope: 'after', withSvgBoxes: false });
            return { devicePixelRatio: window.devicePixelRatio, viewportWidth: m.viewportWidth, viewportHeight: m.viewportHeight, layoutMode: m.layoutMode, scrollWidth: m.scrollWidth, clientWidth: m.clientWidth, noPageHorizontalOverflow: m.noPageHorizontalOverflow, submitHorizontallyInViewport: m.submit.horizontallyInViewport, pass: m.noPageHorizontalOverflow && m.submit.horizontallyInViewport && window.devicePixelRatio === 2 };
        });
        await dprContext.close();

        const zoom200 = {
            methods: {
                'css-zoom-200': 'document.documentElement.style.zoom = "2" (reflows layout into half CSS px width, same mechanism as TC-30)',
                'root-font-200': 'document.documentElement.style.fontSize = "200%" (200% root text size)',
                'cdp-page-scale-200': 'CDP Emulation.setPageScaleFactor(2) (visualViewport.scale = 2 page/pinch zoom; visual viewport is a pan window into non-overflowing page)',
                'device-scale-factor-2': 'Browser context viewport 960x540 CSS px with deviceScaleFactor: 2 (equivalent to 1920x1080 physical px at 200% display scaling)',
            },
            reflowRows: zoomRows,
            reflowAllPass: zoomRows.every((r) => r.pass),
            cdpPageScaleRows: cdpScaleRows,
            cdpPageScaleAllPass: cdpScaleRows.every((r) => r.scaleIs200Percent && r.noPageHorizontalOverflow),
            deviceScaleFactor2Context: dpr2,
        };

        // Virtual keyboard emulation (viewport-height reduction + explicit overlay occlusion band).
        // Scope: headless Chromium viewport / visualViewport measurement; not a physical OS soft keyboard.
        await page.evaluate(RESET_VISUAL_FN);
        const keyboardCasesSpec = [
            { id: 'portrait-390x844-to-390x440', start: { width: 390, height: 844 }, open: { width: 390, height: 440 }, keyboardTopPx: 440, keyboardZoneTop: 440, keyboardZoneBottom: 844, method: 'viewport-height-reduction-844-to-440-visualViewport-measured' },
            { id: 'compact-390x430', start: { width: 390, height: 844 }, open: { width: 390, height: 430 }, keyboardTopPx: 430, keyboardZoneTop: 430, keyboardZoneBottom: 844, method: 'viewport-height-reduction-to-390x430' },
            { id: 'landscape-844x390-overlay-keyboard', start: { width: 844, height: 390 }, open: { width: 844, height: 390 }, keyboardTopPx: 210, keyboardZoneTop: 210, keyboardZoneBottom: 390, method: 'explicit-keyboard-occlusion-top-210px-inside-844x390-landscape-viewport' },
        ];
        const keyboardAfterPanels = [];
        const keyboardBaselinePanels = [];
        const keyboardRows = [];
        for (const k of keyboardCasesSpec) {
            await page.setViewportSize(k.start);
            await page.evaluate(() => {
                window.scrollTo(0, 0);
                window.__r30Ctrl.syncLayout();
                document.getElementById('r30-editor').focus();
            });
            await page.setViewportSize(k.open);
            const afterBeforeReveal = await page.evaluate(() => {
                const m = window.__r30Measure({ scope: 'after', keyboardTopPx: null, withSvgBoxes: false });
                return { submitRect: m.submit.rect, scrollY: window.scrollY };
            });
            const afterState = await page.evaluate((ktop) => {
                const activeBeforeReveal = document.activeElement?.id || null;
                window.__r30Ctrl.ensureActionVisible(ktop);
                const m = window.__r30Measure({ scope: 'after', keyboardTopPx: ktop, withSvgBoxes: true });
                return {
                    activeBeforeReveal,
                    activeElementId: document.activeElement?.id || null,
                    editorStillFocused: document.activeElement?.id === 'r30-editor',
                    submitRect: m.submit.rect,
                    submitBottomAtMostKeyboardTop: m.submit.rect.bottom <= ktop,
                    submitAboveKeyboard: m.submit.aboveKeyboard,
                    submitHorizontallyInViewport: m.submit.horizontallyInViewport,
                    noPageHorizontalOverflow: m.noPageHorizontalOverflow,
                    keyboardCoveredActionCount: m.keyboardCoveredActionCount,
                    scrollY: window.scrollY,
                    visualViewport: m.visualViewport,
                    m,
                };
            }, k.keyboardTopPx);

            // Baseline at the same emulated keyboard size (reset scroll, no reveal controller).
            const baseState = await page.evaluate(({ ktop, openW }) => {
                window.__r30Ctrl.showHarness('baseline');
                window.scrollTo(0, 0);
                document.getElementById('r30-base-editor').focus();
                const m = window.__r30Measure({ scope: 'baseline', keyboardTopPx: ktop, withSvgBoxes: true });
                const out = {
                    submitRect: m.submit.rect,
                    submitAboveKeyboard: m.submit.aboveKeyboard,
                    submitHorizontallyInViewport: m.submit.horizontallyInViewport,
                    keyboardCoveredActionCount: m.keyboardCoveredActionCount,
                    activeElementId: document.activeElement?.id || null,
                    m,
                };
                window.__r30Ctrl.showHarness('after');
                window.scrollTo(0, 0);
                window.__r30Ctrl.syncLayout();
                void openW;
                return out;
            }, { ktop: k.keyboardTopPx, openW: k.open.width });

            const mkPanel = (label, m, ktop, zoneTop, zoneBottom, submitOk, problemLabel) => ({
                label,
                problemLabel,
                viewportWidth: m.viewportWidth,
                viewportHeight: m.viewportHeight,
                keyboardZoneTop: zoneTop,
                keyboardZoneBottom: zoneBottom,
                metrics: {
                    overflowPx: m.overflowPx,
                    clippedCount: m.clippedCount,
                    clippedActionCount: m.clippedActionCount,
                    visiblePaneCount: m.visiblePaneCount,
                    topRowColumnCount: m.topRowColumnCount,
                    tableLocalScroll: m.tableScroll.tableLocalScroll,
                    submitOk,
                    submitLabel: submitOk ? 'Nút Nộp bài KHÔNG bị phím che' : 'Nút Nộp bài BỊ phím che / ngoài khung',
                },
                boxes: m.svgBoxes.map((b) => ({ ...b })),
            });

            keyboardAfterPanels.push(mkPanel(`${k.id} · sau`, afterState.m, k.keyboardTopPx, k.keyboardZoneTop, k.keyboardZoneBottom, afterState.submitAboveKeyboard && afterState.submitHorizontallyInViewport, `Bài #${problems[0].problemNumber}: ${problems[0].title}`));
            keyboardBaselinePanels.push(mkPanel(`${k.id} · trước`, baseState.m, k.keyboardTopPx, k.keyboardZoneTop, k.keyboardZoneBottom, baseState.submitAboveKeyboard === true && baseState.submitHorizontallyInViewport, `Bài #${problems[0].problemNumber}: ${problems[0].title}`));

            await page.evaluate(() => { window.scrollTo(0, 0); window.__r30Ctrl.syncLayout(); });
            await shoot(page, `keyboard-after-${k.id}.png`);
            keyboardRows.push({
                id: k.id,
                method: k.method,
                startViewport: k.start,
                emulatedKeyboardViewport: k.open,
                keyboardTopPx: k.keyboardTopPx,
                emulationScope: 'headless Chromium viewport/visualViewport emulation (not physical OS soft keyboard; IME/process input method NOT_RUN)',
                afterBeforeReveal,
                after: {
                    activeBeforeReveal: afterState.activeBeforeReveal,
                    activeElementId: afterState.activeElementId,
                    editorStillFocused: afterState.editorStillFocused,
                    submitRect: afterState.submitRect,
                    submitBottomAtMostKeyboardTop: afterState.submitBottomAtMostKeyboardTop,
                    submitAboveKeyboard: afterState.submitAboveKeyboard,
                    submitHorizontallyInViewport: afterState.submitHorizontallyInViewport,
                    noPageHorizontalOverflow: afterState.noPageHorizontalOverflow,
                    keyboardCoveredActionCount: afterState.keyboardCoveredActionCount,
                    scrollY: afterState.scrollY,
                    visualViewport: afterState.visualViewport,
                    pass: afterState.editorStillFocused && afterState.submitBottomAtMostKeyboardTop && afterState.submitAboveKeyboard && afterState.submitHorizontallyInViewport && afterState.noPageHorizontalOverflow && afterState.keyboardCoveredActionCount === 0,
                },
                baselineWithoutResponsiveController: {
                    submitRect: baseState.submitRect,
                    submitAboveKeyboard: baseState.submitAboveKeyboard,
                    submitHorizontallyInViewport: baseState.submitHorizontallyInViewport,
                    keyboardCoveredActionCount: baseState.keyboardCoveredActionCount,
                    coveredCountExcludesScrollableTableCells: baseState.m.excludedInsideInternalScrollCount,
                },
            });
        }
        await page.evaluate(RESET_VISUAL_FN);
        const virtualKeyboard = {
            scopeLabel: 'Chromium headless viewport-resize / explicit keyboardTopPx occlusion + visualViewport measurement; physical OS soft keyboard NOT_RUN',
            cases: keyboardRows,
            allAfterPass: keyboardRows.every((r) => r.after.pass),
            allBaselineCoveredWithoutAdaptation: keyboardRows.every((r) => r.baselineWithoutResponsiveController.submitAboveKeyboard === false),
            panelsAfter: keyboardAfterPanels,
            panelsBefore: keyboardBaselinePanels,
        };

        // State preservation: real keyboard input (Vietnamese diacritics + emoji), scroll, active pane, single shared model.
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(RESET_VISUAL_FN);
        await page.evaluate(() => {
            window.__r30Ctrl.syncLayout();
            window.__r30Ctrl.selectPane('statement');
        });
        await page.click('#r30-editor');
        await page.evaluate(() => {
            const ed = document.getElementById('r30-editor');
            ed.setSelectionRange(ed.value.length, ed.value.length);
            ed.focus();
        });
        await page.keyboard.type(' // typed-ascii ');
        await page.keyboard.insertText('Tiếng Việt có dấu Đường sắt 🚀🧪✨\nDòng hai nhập bằng bàn phím');

        const preTransition = await page.evaluate(() => {
            const stmtEl = document.getElementById('r30-pane-statement');
            const ed = document.getElementById('r30-editor');
            const tw = document.getElementById('r30-table-wrap');
            const stmtMax = stmtEl.scrollHeight - stmtEl.clientHeight;
            const edMax = ed.scrollHeight - ed.clientHeight;
            stmtEl.scrollTop = Math.max(20, Math.min(160, Math.floor(stmtMax * 0.5)));
            ed.scrollTop = Math.max(20, Math.min(120, Math.floor(edMax * 0.4)));
            ed.scrollLeft = 36;
            tw.scrollLeft = 120;
            window.__r30Ctrl.captureScrolls();
            const draftText = window.__r30Ctrl.store.session.draftText;
            const bytes = Array.from(new TextEncoder().encode(draftText));

            // CRLF model-level byte-identical round trip vs HTML textarea LF normalization.
            const M = window.__r30Model;
            const crlfInput = 'Dòng 1 tiếng Việt 🚀\r\nDòng 2\r\nDòng 3';
            let s = M.createPaneSession({ draftText: '' });
            s = M.reducePaneSession(s, { type: 'input', text: crlfInput });
            const modelBytes = new TextEncoder().encode(s.draftText);
            const inputBytes = new TextEncoder().encode(crlfInput);

            return {
                draftText,
                draftByteLength: bytes.length,
                editorValueEqualsModelDraft: ed.value === draftText,
                textareaValue: ed.value,
                initialActivePane: window.__r30Ctrl.store.session.activePane,
                stmtScrollTop: stmtEl.scrollTop,
                stmtScrollMax: stmtMax,
                editorScrollTop: ed.scrollTop,
                editorScrollMax: edMax,
                editorScrollLeft: ed.scrollLeft,
                tableScrollLeft: tw.scrollLeft,
                windowScrollXAtTableScroll: window.scrollX,
                crlfModelByteIdentical: modelBytes.length === inputBytes.length && modelBytes.every((b, i) => b === inputBytes[i]),
                crlfTextareaRenderLfNormalized: !s.lastRenderedEditorText.includes('\r') && s.lastRenderedEditorText.length === crlfInput.length - 2,
            };
        });
        assert.ok(preTransition.stmtScrollTop > 0 && preTransition.editorScrollTop > 0 && preTransition.editorScrollLeft > 0, 'statement and editor scroll offsets are non-zero before transitions');

        const snapshotStep = (label) => page.evaluate((lbl) => {
            const ed = document.getElementById('r30-editor');
            const stmtEl = document.getElementById('r30-pane-statement');
            const m = window.__r30Measure({ scope: 'after', withSvgBoxes: false });
            return {
                label: lbl,
                layoutMode: m.layoutMode,
                activePane: m.activePane,
                visiblePaneCount: m.visiblePaneCount,
                topRowColumnCount: m.topRowColumnCount,
                editorDomCount: document.querySelectorAll('#r30-after-shell textarea').length,
                storeSameReference: window.__r30Ctrl.store === window.__r30OriginalStore,
                draftMatchesPreTransition: window.__r30Ctrl.store.session.draftText.length > 0 && window.__r30Ctrl.store.session.lastRenderedEditorText === ed.value,
                noPageHorizontalOverflow: m.noPageHorizontalOverflow,
                stmtScrollTopNow: stmtEl.scrollTop,
                editorScrollTopNow: ed.scrollTop,
            };
        }, label);

        const stepTrace = [];
        // Container 3-col -> container 2-col -> viewport tabs 390 -> rotate 844x390 -> rotate 390x844 -> back 1440 3-col.
        await page.evaluate((threeMin) => {
            document.getElementById('r30-container').style.width = Math.round(threeMin + 60) + 'px';
            window.__r30Ctrl.syncLayout();
        }, containerSpace.minDecisionThresholds.threeColumnMinWidth);
        stepTrace.push(await snapshotStep('container-three-columns'));

        await page.evaluate((twoMin) => {
            document.getElementById('r30-container').style.width = Math.round(twoMin + 24) + 'px';
            window.__r30Ctrl.syncLayout();
        }, containerSpace.minDecisionThresholds.twoColumnMinWidth);
        stepTrace.push(await snapshotStep('container-two-columns'));

        await page.evaluate(() => { document.getElementById('r30-container').style.width = ''; });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.__r30Ctrl.syncLayout());
        stepTrace.push(await snapshotStep('viewport-tabs-390x844'));

        await page.setViewportSize({ width: 844, height: 390 });
        await page.evaluate(() => window.__r30Ctrl.syncLayout());
        stepTrace.push(await snapshotStep('rotated-landscape-844x390'));

        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.__r30Ctrl.syncLayout());
        stepTrace.push(await snapshotStep('rotated-back-portrait-390x844'));

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => {
            document.getElementById('r30-container').style.width = '';
            window.__r30Ctrl.syncLayout();
        });
        stepTrace.push(await snapshotStep('returned-three-columns-1440'));

        // Also verify real tab click selection survives 3-col round trip.
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.__r30Ctrl.syncLayout());
        await page.click('#r30-mobile-tabs button[data-r30-tab="editor"]');
        const tabAfterClick = await page.evaluate(() => ({ activePane: window.__r30Ctrl.store.session.activePane, selectedTabText: document.querySelector('#r30-mobile-tabs button.active')?.textContent }));
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.evaluate(() => window.__r30Ctrl.syncLayout());
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => window.__r30Ctrl.syncLayout());
        const tabAfterRoundTrip = await page.evaluate(() => ({ activePane: window.__r30Ctrl.store.session.activePane, selectedTabText: document.querySelector('#r30-mobile-tabs button.active')?.textContent, activeTabAriaSelected: document.querySelector('#r30-mobile-tabs button[aria-selected="true"]')?.dataset.r30Tab }));

        // Return to 1440 three-columns and assert exact scroll + byte-identical draft restoration.
        await page.setViewportSize({ width: 1440, height: 900 });
        const finalRestore = await page.evaluate(() => {
            window.__r30Ctrl.syncLayout();
            const stmtEl = document.getElementById('r30-pane-statement');
            const ed = document.getElementById('r30-editor');
            const d = window.__r30Ctrl.store.session.draftText;
            return {
                draftText: d,
                byteLength: new TextEncoder().encode(d).length,
                stmtScrollTop: stmtEl.scrollTop,
                editorScrollTop: ed.scrollTop,
                editorScrollLeft: ed.scrollLeft,
                layoutMode: window.__r30Ctrl.store.session.layoutMode,
                editorDomCount: document.querySelectorAll('#r30-after-shell textarea').length,
            };
        });

        const statePreservation = {
            typedWith: ['page.keyboard.type ASCII', 'page.keyboard.insertText Vietnamese diacritics + emoji'],
            typedSuffixContainsVietnameseAndEmoji: preTransition.draftText.includes('Tiếng Việt có dấu Đường sắt 🚀🧪✨'),
            initialDraftByteLength: preTransition.draftByteLength,
            finalDraftByteLength: finalRestore.byteLength,
            editorValueEqualsModelDraftAfterTyping: preTransition.editorValueEqualsModelDraft,
            draftByteIdenticalAfterTransitions: preTransition.draftText === finalRestore.draftText,
            initialScroll: { statementScrollTop: preTransition.stmtScrollTop, editorScrollTop: preTransition.editorScrollTop, editorScrollLeft: preTransition.editorScrollLeft },
            finalScroll: { statementScrollTop: finalRestore.stmtScrollTop, editorScrollTop: finalRestore.editorScrollTop, editorScrollLeft: finalRestore.editorScrollLeft },
            scrollTopAndLeftExactRestored: preTransition.stmtScrollTop === finalRestore.stmtScrollTop && preTransition.editorScrollTop === finalRestore.editorScrollTop && preTransition.editorScrollLeft === finalRestore.editorScrollLeft,
            initialActivePane: preTransition.initialActivePane,
            activePanePreservedAcrossLayoutOnlyTransitions: stepTrace.every((s) => s.activePane === preTransition.initialActivePane),
            crlfModelByteIdentical: preTransition.crlfModelByteIdentical,
            crlfTextareaHtmlLfNormalization: preTransition.crlfTextareaRenderLfNormalized,
            singleSharedDraftModel: stepTrace.every((s) => s.editorDomCount === 1 && s.storeSameReference) && finalRestore.editorDomCount === 1,
            noDuplicatedEditorDomNodes: stepTrace.every((s) => s.editorDomCount === 1),
            tableScrolledIndependentlyWithoutWindowHorizontalScroll: preTransition.tableScrollLeft > 0 && preTransition.windowScrollXAtTableScroll === 0,
            tabClickSelectionPersisted: tabAfterClick.activePane === 'editor' && tabAfterRoundTrip.activePane === 'editor' && tabAfterRoundTrip.activeTabAriaSelected === 'editor',
            tabClickDetail: { afterClick: tabAfterClick, afterRoundTrip: tabAfterRoundTrip },
            steps: stepTrace,
        };
        statePreservation.pass = statePreservation.typedSuffixContainsVietnameseAndEmoji
            && statePreservation.draftByteIdenticalAfterTransitions
            && statePreservation.scrollTopAndLeftExactRestored
            && statePreservation.activePanePreservedAcrossLayoutOnlyTransitions
            && statePreservation.crlfModelByteIdentical
            && statePreservation.singleSharedDraftModel
            && statePreservation.tableScrolledIndependentlyWithoutWindowHorizontalScroll
            && statePreservation.tabClickSelectionPersisted;

        // Before/after at 320, 390, 768, 1366, 1920 px on the exact same real problem (problem 1 and problem 21).
        const runBeforeAfterForProblem = async (problemIndex) => {
            await page.evaluate((idx) => {
                window.__r30Ctrl.setProblem(idx);
                window.__r30Ctrl.measureMinContent();
            }, problemIndex);
            const rows = [];
            for (const width of CANONICAL_WIDTHS) {
                const height = width <= 390 ? 844 : width === 768 ? 1024 : 900;
                await page.setViewportSize({ width, height });
                const beforeM = await page.evaluate(() => {
                    window.__r30Ctrl.showHarness('baseline');
                    window.scrollTo(0, 0);
                    return window.__r30Measure({ scope: 'baseline', withSvgBoxes: true });
                });
                if (problemIndex === 0) await shoot(page, `before-${width}px-problem1.png`);

                const afterM = await page.evaluate(() => {
                    window.__r30Ctrl.showHarness('after');
                    window.scrollTo(0, 0);
                    window.__r30Ctrl.syncLayout();
                    const m = window.__r30Measure({ scope: 'after', withSvgBoxes: true });
                    if (m.layoutMode === 'tabs') {
                        const prev = window.__r30Ctrl.store.session.activePane;
                        window.__r30Ctrl.selectPane('statement');
                        const mt = window.__r30Measure({ scope: 'after', withSvgBoxes: false });
                        window.__r30Ctrl.selectPane(prev);
                        m.tableScroll = mt.tableScroll;
                        m.excludedInsideInternalScrollCount = mt.excludedInsideInternalScrollCount;
                        m.tableScrollMeasuredInStatementTab = true;
                    }
                    return m;
                });
                if (problemIndex === 0) await shoot(page, `after-${width}px-problem1.png`);
                rows.push({ width, height, beforeM, afterM });
            }
            return rows;
        };

        const beforeAfterProblem1Raw = await runBeforeAfterForProblem(0);
        const beforeAfterProblem21Raw = await runBeforeAfterForProblem(1);

        const summarizeBeforeAfterRow = (r) => ({
            width: r.width,
            viewportHeight: r.height,
            before: {
                fixture: BEFORE_ID,
                scrollWidth: r.beforeM.scrollWidth,
                clientWidth: r.beforeM.clientWidth,
                overflowPx: r.beforeM.overflowPx,
                noPageHorizontalOverflow: r.beforeM.noPageHorizontalOverflow,
                clippedCount: r.beforeM.clippedCount,
                clippedActionCount: r.beforeM.clippedActionCount,
                clippedSelectors: r.beforeM.clipped.map((c) => c.selector),
                primaryActionClipped: r.beforeM.clipped.some((c) => c.isPrimaryAction),
                submitHorizontallyInViewport: r.beforeM.submit.horizontallyInViewport,
                visiblePaneCount: r.beforeM.visiblePaneCount,
                topRowColumnCount: r.beforeM.topRowColumnCount,
                tableLocalScroll: r.beforeM.tableScroll.tableLocalScroll,
                lineBoxCount: r.beforeM.lineBreaks.lineBoxCount,
                proseWhiteSpace: r.beforeM.lineBreaks.whiteSpace,
            },
            after: {
                fixture: AFTER_ID,
                layoutMode: r.afterM.layoutMode,
                scrollWidth: r.afterM.scrollWidth,
                clientWidth: r.afterM.clientWidth,
                overflowPx: r.afterM.overflowPx,
                noPageHorizontalOverflow: r.afterM.noPageHorizontalOverflow,
                clippedCount: r.afterM.clippedCount,
                clippedActionCount: r.afterM.clippedActionCount,
                clipped: r.afterM.clipped.map((c) => ({ selector: c.selector, reason: c.reason, left: c.left, right: c.right, overflowPx: c.overflowPx })),
                excludedInsideInternalScrollCount: r.afterM.excludedInsideInternalScrollCount,
                primaryActionClipped: r.afterM.clipped.some((c) => c.isPrimaryAction),
                submitHorizontallyInViewport: r.afterM.submit.horizontallyInViewport,
                submitOk: r.afterM.submit.ok,
                submitRect: r.afterM.submit.rect,
                visiblePaneCount: r.afterM.visiblePaneCount,
                topRowColumnCount: r.afterM.topRowColumnCount,
                tableLocalScroll: r.afterM.tableScroll.tableLocalScroll,
                tableScrollMeasuredInStatementTab: Boolean(r.afterM.tableScrollMeasuredInStatementTab),
                tableOverflowX: r.afterM.tableScroll.overflowX,
                tableScrollWidth: r.afterM.tableScroll.scrollWidth,
                tableClientWidth: r.afterM.tableScroll.clientWidth,
                lineBoxCount: r.afterM.lineBreaks.lineBoxCount,
                proseWhiteSpace: r.afterM.lineBreaks.whiteSpace,
            },
        });

        const problem1Rows = beforeAfterProblem1Raw.map(summarizeBeforeAfterRow);
        const problem21Rows = beforeAfterProblem21Raw.map(summarizeBeforeAfterRow);
        const p1 = problems[0];
        const p1Label = `Bài #${p1.problemNumber} (${p1.dirName}): ${p1.title}`;
        const mkWidthPanel = (tag, raw, m, ok, problemLabel) => ({
            label: `${tag} · ${raw.width} CSS px`,
            problemLabel,
            viewportWidth: m.viewportWidth,
            viewportHeight: m.viewportHeight,
            keyboardZoneTop: null,
            keyboardZoneBottom: null,
            metrics: {
                overflowPx: m.overflowPx,
                clippedCount: m.clippedCount,
                clippedActionCount: m.clippedActionCount,
                visiblePaneCount: m.visiblePaneCount,
                topRowColumnCount: m.topRowColumnCount,
                tableLocalScroll: m.tableScroll.tableLocalScroll,
                submitOk: ok,
                submitLabel: ok ? 'Nút Nộp bài hiển thị đủ, không bị che' : 'Nút Nộp bài bị cắt / ngoài khung',
            },
            boxes: m.svgBoxes.map((b) => ({ ...b })),
        });

        const widthBeforePanels = beforeAfterProblem1Raw.map((r) => mkWidthPanel('Trước', r, r.beforeM, r.beforeM.submit.horizontallyInViewport, p1Label));
        const widthAfterPanels = beforeAfterProblem1Raw.map((r) => mkWidthPanel('Sau', r, r.afterM, r.afterM.submit.ok, p1Label));

        const beforeAfter = {
            baselineFixture: BEFORE_ID,
            afterFixture: AFTER_ID,
            baselineDefinition: 'Unadapted baseline fixture: fixed 3 columns of 320px (984px track width), no local table scroll wrapper, nowrap action bar with 4 buttons and nowrap long text/code; baseline is a fixture, not product code.',
            canonicalWidths: [...CANONICAL_WIDTHS],
            problem1: problem1Rows,
            problem21: problem21Rows,
            summary: {
                problem1SameRealSourceForBeforeAndAfter: p1.sourceRel,
                beforeOverflowWidthCountProblem1: problem1Rows.filter((r) => !r.before.noPageHorizontalOverflow).length,
                beforeTotalClippedElementsAcross5Widths: problem1Rows.reduce((s, r) => s + r.before.clippedCount, 0),
                beforeSubmitClippedWidthCount: problem1Rows.filter((r) => r.before.primaryActionClipped).length,
                afterOverflowWidthCountProblem1: problem1Rows.filter((r) => !r.after.noPageHorizontalOverflow).length,
                afterTotalClippedElementsAcross5Widths: problem1Rows.reduce((s, r) => s + r.after.clippedCount, 0),
                afterSubmitClippedWidthCount: problem1Rows.filter((r) => !r.after.submitOk).length,
            afterTableLocalScrollAll5: problem1Rows.every((r) => r.after.tableLocalScroll),
                problem21AfterOverflowWidthCount: problem21Rows.filter((r) => !r.after.noPageHorizontalOverflow).length,
                problem21AfterClippedCountTotal: problem21Rows.reduce((s, r) => s + r.after.clippedCount, 0),
            },
        };
        beforeAfter.summary.pass = beforeAfter.summary.beforeOverflowWidthCountProblem1 === 5
            && beforeAfter.summary.beforeTotalClippedElementsAcross5Widths > 0
            && beforeAfter.summary.beforeSubmitClippedWidthCount >= 2
            && beforeAfter.summary.afterOverflowWidthCountProblem1 === 0
            && beforeAfter.summary.afterTotalClippedElementsAcross5Widths === 0
            && beforeAfter.summary.afterSubmitClippedWidthCount === 0
            && beforeAfter.summary.afterTableLocalScrollAll5
            && beforeAfter.summary.problem21AfterOverflowWidthCount === 0
            && beforeAfter.summary.problem21AfterClippedCountTotal === 0;

        const clippedElementReport = {
            definition: 'Elements with rect.right > innerWidth + 0.5 or rect.left < -0.5, excluding descendants of internally horizontally scrollable regions (overflowX auto|scroll with scrollWidth > clientWidth).',
            afterByCanonicalWidth: Object.fromEntries(problem1Rows.map((r) => [String(r.width), r.after.clipped])),
            beforeByCanonicalWidth: Object.fromEntries(problem1Rows.map((r) => [String(r.width), r.before.clippedSelectors])),
            afterSubmitInClippedListCount: problem1Rows.filter((r) => r.after.primaryActionClipped).length,
            beforeSubmitInClippedListCount: problem1Rows.filter((r) => r.before.primaryActionClipped).length,
            afterScrollableTableElementsExcludedCount: problem1Rows.map((r) => ({ width: r.width, excludedCount: r.after.excludedInsideInternalScrollCount })),
        };

        const summary = {
            containerSpaceBreakpointsPass: containerSpace.allModesCovered && containerSpace.allMatchModel,
            viewportSweepPass: viewportSweep.allNoPageOverflow && viewportSweep.allTableLocalScroll && viewportSweep.allCodeLocalScroll && viewportSweep.allSubmitHorizontallyInViewport && viewportSweep.allZeroClippedElements && viewportSweep.lineBreakReflow.monotonicNonDecreasingAsWidthShrinks && viewportSweep.lineBreakReflow.wrapProbeAllBudgetsWithinLimit && viewportSweep.lineBreakReflow.longTokenWithoutBreakOverflowsAcrossSweep,
            orientationPass: orientation.allPass,
            zoom200Pass: zoom200.reflowAllPass && zoom200.cdpPageScaleAllPass && zoom200.deviceScaleFactor2Context.pass,
            virtualKeyboardEmulationPass: virtualKeyboard.allAfterPass,
            statePreservationPass: statePreservation.pass,
            beforeAfterPass: beforeAfter.summary.pass,
            runtimeNoPageErrors: pageErrors.length === 0 && externalCounter.count === 0,
        };
        summary.allPass = Object.values(summary).every(Boolean);

        const evidenceCore = {
            schemaVersion: 1,
            phase: 30,
            title: 'Phase 30 — Responsive layout 320–1920 CSS px, zoom 200%, orientation, keyboard emulation, pane/tab preservation',
            visualEvidenceLabel: 'DOM-geometry SVG render (không phải raster screenshot)',
            visualEvidenceNote: 'Committed SVGs are deterministic geometry renders reconstructed from measured getBoundingClientRect boxes and computed styles. Raster PNG screenshots from Playwright are saved only into gitignored scratch (not committed, because repo convention tracks 0 PNG files).',
            problems: problems.map((p) => ({
                problemNumber: p.problemNumber,
                dirName: p.dirName,
                sourceRel: p.sourceRel,
                title: p.title,
                difficulty: p.difficulty,
                statementViCharLength: p.statementVi.length,
                statementViSha256: sha256Hex(p.statementVi),
                samplesCount: p.samples.length,
            })),
            transport: {
                origin: VIRTUAL_ORIGIN,
                routePattern: 'context.route(**/*) virtual origin — 0 HTTP listening sockets',
                servedFiles: [...servedSet].sort(),
                externalRequestCount: externalCounter.count,
            },
            shippedCleanCss: shippedCss,
            runtimeHealth: { pageErrorCount: pageErrors.length, pageErrors, externalRequestCount: externalCounter.count },
            containerSpace,
            viewportSweep,
            orientation,
            zoom200,
            virtualKeyboard: {
                scopeLabel: virtualKeyboard.scopeLabel,
                cases: virtualKeyboard.cases,
                allAfterPass: virtualKeyboard.allAfterPass,
                allBaselineCoveredWithoutAdaptation: virtualKeyboard.allBaselineCoveredWithoutAdaptation,
            },
            statePreservation,
            beforeAfter,
            clippedElementReport,
            summary,
        };
        const finalized = finalizeEvidence(evidenceCore);

        const svgBefore = buildGeometrySvg({
            variant: 'before',
            title: `Phase 30 · TRƯỚC — ${BEFORE_ID} (cố định 3 cột × 320px, bảng không cuộn riêng)`,
            subtitle: '5 chiều rộng bắt buộc 320 / 390 / 768 / 1366 / 1920 CSS px (hàng 1) + ca bàn phím giả lập trên baseline (hàng 2). Cùng bài #1.',
            panels: [...widthBeforePanels, ...keyboardBaselinePanels],
        });
        const svgAfter = buildGeometrySvg({
            variant: 'after',
            title: 'Phase 30 · SAU — Bố cục thích ứng theo không gian nội dung + CSS sạch tại HEAD',
            subtitle: '5 chiều rộng bắt buộc 320 / 390 / 768 / 1366 / 1920 CSS px (hàng 1) + 3 ca bàn phím giả lập không che nút Nộp bài (hàng 2). Cùng bài #1.',
            panels: [...widthAfterPanels, ...keyboardAfterPanels],
        });

        return { evidence: finalized.object, evidenceText: finalized.text, svgBefore, svgAfter, screenshots: shots };
    } finally {
        if (ownBrowser) await browser.close().catch(() => {});
    }
}

const isDirectRun = (() => {
    if (!process.argv[1]) return false;
    try {
        return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
    } catch {
        return false;
    }
})();

if (isDirectRun) {
    const writeFiles = process.argv.includes('--write');
    const sIdx = process.argv.indexOf('--screenshots');
    const screenshotDir = sIdx >= 0 && process.argv[sIdx + 1] ? resolve(process.argv[sIdx + 1]) : null;
    const result = await runAudit({ rootDir: REPO_ROOT, screenshotDir });
    if (writeFiles) {
        const releaseDir = join(REPO_ROOT, 'infra/release');
        writeFileSync(join(releaseDir, 'responsive-phase30-evidence-v1.json'), result.evidenceText, 'utf8');
        writeFileSync(join(releaseDir, 'responsive-phase30-before-v1.svg'), result.svgBefore, 'utf8');
        writeFileSync(join(releaseDir, 'responsive-phase30-after-v1.svg'), result.svgAfter, 'utf8');
        console.log('WROTE canonical JSON + before/after SVGs');
    }
    console.log(JSON.stringify({ allPass: result.evidence.summary.allPass, summary: result.evidence.summary, screenshotsSaved: result.screenshots.length }, null, 2));
    if (!result.evidence.summary.allPass) process.exitCode = 1;
}
