#!/usr/bin/env node
/**
 * Phase 29 accessibility keyboard/focus/keymap audit in real Chromium via
 * playwright-core over a virtual origin (Playwright route wildcard) with zero
 * host listening sockets. Harness DOM exercises the pure model plus clean HEAD
 * modules (`overlay.mjs`, `graph-document.mjs`, `workbench.mjs`).
 *
 * Scope: focused DOM harness + pure model + clean HEAD modules. Production
 * `workspace-view.mjs` wiring is NOT modified or claimed. Screen reader speech
 * (NVDA/JAWS/VoiceOver/TalkBack) is NOT_RUN_SCREEN_READER.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/a11y-phase29-evidence-v1.json';
export const MODEL_REL = 'tests/spec-models/domain/accessibility/focus-keymap-model.mjs';
export const VIRTUAL_ORIGIN = 'http://codenavi-a11y29.test';

const require = createRequire(import.meta.url);
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
};

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeysDeep(value[k]);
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

export function finalizeEvidence(core) {
    const withHash = { ...core, payloadSha256: computePayloadSha256(core) };
    return { object: withHash, text: serializeCanonical(withHash) };
}

async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright-core', 'playwright']) {
        try { candidates.push(pathToFileURL(require.resolve(pkg)).href); } catch {}
        candidates.push(pkg);
    }
    for (const c of candidates) {
        try {
            const mod = await import(c);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('playwright-core not found');
}

function candidateBrowserPaths() {
    if (process.platform !== 'win32') {
        return {
            chrome: [process.env.CODENAVI_CHROMIUM, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean),
            edge: [process.env.CODENAVI_EDGE].filter(Boolean),
            firefox: ['/usr/bin/firefox'].filter(Boolean),
        };
    }
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    return {
        chrome: [
            process.env.CODENAVI_CHROMIUM,
            join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ].filter(Boolean),
        edge: [
            process.env.CODENAVI_EDGE,
            join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ].filter(Boolean),
        firefox: [
            join(pf, 'Mozilla Firefox', 'firefox.exe'),
            join(pf86, 'Mozilla Firefox', 'firefox.exe'),
        ],
    };
}

function findExisting(list) {
    return list.find((p) => p && existsSync(p)) || null;
}

const CSS_TEXT = [
    '*{box-sizing:border-box}body{margin:0;font-family:Arial,sans-serif;line-height:1.45;color:#17212b;background:#fff}',
    'header,main,section,.card{max-width:100%;min-width:0}section{margin:14px 16px;padding:12px;border:1px solid #ccd4dd;border-radius:6px}',
    'button,input,textarea{max-width:100%;font:inherit;padding:6px 10px;margin:4px 4px 4px 0}textarea{width:100%;min-height:84px}',
    'a{margin-right:10px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}',
    '.skip-link{position:absolute;left:-9999px;top:0;z-index:9999;background:#ff0;color:#000;padding:10px}',
    '.skip-link:focus{position:fixed;left:12px;top:12px;background:#ff0;color:#000;outline:3px solid #000}',
    '.verdict{display:inline-block;padding:4px 8px;margin:4px;border-radius:4px;font-weight:700;color:#fff}',
    '.v-ac{background:#137333;color:#fff}.v-wa{background:#b31412;color:#fff}.v-ce{background:#8a5300;color:#fff}.v-tle{background:#3c4043;color:#fff}.v-re{background:#5b2c6f;color:#fff}',
    '.err-text{color:#b31412;font-weight:600}.badge-pass{color:#137333}.badge-fail{color:#b31412}',
    '.node-btn[aria-pressed="true"]{outline:3px solid #1967d2}',
    '.motion-box{width:80px;height:24px;background:#1967d2;animation:pulse 2s linear infinite;transition:transform 0.6s ease}',
    '@keyframes pulse{0%{transform:scale(1)}50%{transform:scale(1.15)}100%{transform:scale(1)}}',
    '@media (prefers-reduced-motion: reduce){.motion-box{animation:none;transition:none}}',
    '.table-wrap{max-width:100%;overflow-x:auto}table{border-collapse:collapse}th,td{border:1px solid #8892a0;padding:6px 10px}',
    'td:focus,th[scope="row"]:focus{outline:3px solid #1967d2;outline-offset:-3px}',
].join('\n');

function mainHarnessHtml() {
    return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>A11y Phase 29 Harness</title>
<link rel="stylesheet" href="/harness.css"></head><body>
<a id="skip-link" class="skip-link" href="#main-content">Bỏ qua tới nội dung chính</a>
<div id="codenavi">
<header id="site-header"><h1>CodeNavi — Khả năng tiếp cận Phase 29</h1>
<nav aria-label="Điều hướng chính"><a id="nav-1" href="#sec-focus">Thứ tự focus</a><a id="nav-2" href="#sec-tabs">Tab và modal</a><a id="nav-3" href="#sec-studio">Studio</a></nav>
</header>
<main id="main-content" tabindex="-1">
<section id="sec-focus" aria-labelledby="h-focus"><h2 id="h-focus">1. Thứ tự focus và liên kết bỏ qua</h2><h3>Chi tiết bỏ qua phần tử không focus được</h3>
<div id="focus-probe">
<a id="fo-a" href="#sec-icon">Liên kết A</a>
<button id="fo-b" type="button">Nút B</button>
<button id="fo-disabled" type="button" disabled>Nút vô hiệu</button>
<button id="fo-neg" type="button" tabindex="-1">Tabindex âm</button>
<div inert><button id="fo-inert" type="button">Trong vùng inert</button></div>
<button id="fo-hidden-attr" type="button" hidden>Nút hidden</button>
<button id="fo-display-none" type="button" style="display:none">Ẩn display</button>
<button id="fo-vis-hidden" type="button" style="visibility:hidden">Ẩn visibility</button>
<button id="fo-c" type="button">Nút C</button>
</div></section>

<section id="sec-icon" aria-labelledby="h-icon"><h2 id="h-icon">2. Nhãn biểu tượng và thông báo lỗi</h2>
<button id="icon-save" class="icon-btn" data-icon-only="true" aria-label="Lưu nháp"><svg aria-hidden="true" width="16" height="16"><path d="M2 2h12v12H2z"/></svg></button>
<span id="lbl-del" class="sr-only">Xóa mục</span>
<button id="icon-del" class="icon-btn" data-icon-only="true" aria-labelledby="lbl-del"><svg aria-hidden="true" width="16" height="16"><path d="M2 2h12v12H2z"/></svg></button>
<button id="icon-zoom" class="icon-btn" data-icon-only="true" title="Phóng to sơ đồ"><svg aria-hidden="true" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg></button>
<button id="icon-filter" class="icon-btn" data-icon-only="true"><svg width="16" height="16"><title>Lọc danh sách</title><circle cx="8" cy="8" r="5"/></svg></button>
<form id="err-form"><label for="title-input">Tiêu đề bài nộp</label>
<input id="title-input" name="title" value="" aria-describedby="title-error">
<button id="validate-btn" type="submit">Kiểm tra nhập liệu</button>
<div id="title-error" class="err-text" role="alert"></div>
<div id="form-live" class="sr-only" role="status" aria-live="polite"></div>
</form></section>

<section id="sec-noncolor" aria-labelledby="h-noncolor"><h2 id="h-noncolor">3. Mã hóa trạng thái không chỉ bằng màu</h2>
<div id="verdict-row">
<span class="verdict v-ac" data-verdict="AC"><span class="sym" aria-hidden="true">✓</span> AC · Đạt</span>
<span class="verdict v-wa" data-verdict="WA"><span class="sym" aria-hidden="true">✕</span> WA · Sai</span>
<span class="verdict v-ce" data-verdict="CE"><span class="sym" aria-hidden="true">⚠</span> CE · Lỗi biên dịch</span>
<span class="verdict v-tle" data-verdict="TLE"><span class="sym" aria-hidden="true">⏱</span> TLE · Quá thởi gian</span>
<span class="verdict v-re" data-verdict="RE"><span class="sym" aria-hidden="true">!</span> RE · Lỗi thực thi</span>
</div></section>

<section id="sec-tabs" aria-labelledby="h-tabs"><h2 id="h-tabs">4. Tab và hộp thoại modal</h2>
<div role="tablist" aria-label="Chế độ luyện tập" id="mode-tabs">
<button type="button" role="tab" id="tab-1" aria-selected="true" aria-controls="panel-1" tabindex="0">Bài tập</button>
<button type="button" role="tab" id="tab-2" aria-selected="false" aria-controls="panel-2" tabindex="-1">Sơ đồ</button>
<button type="button" role="tab" id="tab-3" aria-selected="false" aria-controls="panel-3" tabindex="-1">Truy vấn</button>
</div>
<div role="tabpanel" id="panel-1" aria-labelledby="tab-1">Nội dung Bài tập <button type="button" id="panel-1-btn">Hành động Bài tập</button></div>
<div role="tabpanel" id="panel-2" aria-labelledby="tab-2" hidden>Nội dung Sơ đồ <button type="button" id="panel-2-btn">Hành động Sơ đồ</button></div>
<div role="tabpanel" id="panel-3" aria-labelledby="tab-3" hidden>Nội dung Truy vấn <button type="button" id="panel-3-btn">Hành động Truy vấn</button></div>
<div style="margin-top:10px"><button type="button" id="modal-opener">Mở hộp thoại</button></div>
</section>

<section id="sec-learner" aria-labelledby="h-learner"><h2 id="h-learner">5. Vòng luyện tập bằng bàn phím</h2>
<div id="learner-catalog">
<label for="learner-search">Tìm bài (phím / hoặc Ctrl+K)</label>
<input id="learner-search" type="search" aria-describedby="search-help">
<span id="search-help">Gõ từ khóa rồi Enter lọc danh sách</span>
<button type="button" id="filter-btn">Lọc</button>
<div id="problem-list" role="list">
<button type="button" class="problem-btn" data-pid="p1">Tổng hai số</button>
<button type="button" class="problem-btn" data-pid="p2">Đường đi ngắn nhất</button>
<button type="button" class="problem-btn" data-pid="p3">Dãy con lớn nhất</button>
<button type="button" class="problem-btn" data-pid="p4">Đường bao lồi</button>
</div></div>
<div id="problem-detail" hidden aria-labelledby="detail-title">
<h3 id="detail-title" tabindex="-1">Chi tiết bài</h3>
<p id="statement-text">Cho hai số a và b, in tổng a + b. Mã nguồn đang sai cần sửa.</p>
<p id="editor-guidance"></p>
<label for="code-editor">Trình soạn thảo mã nguồn</label>
<textarea id="code-editor" aria-describedby="editor-guidance editor-exit-hint" spellcheck="false">print(a)</textarea>
<div id="editor-exit-hint" class="sr-only" aria-live="polite"></div>
<button type="button" id="after-editor-btn">Nút sau editor</button>
<button type="button" id="run-submit-btn">Chạy / Nộp bài</button>
<button type="button" id="back-to-list-btn">Quay lại danh sách</button>
<div id="verdict-badge" class="verdict" data-state="none" style="display:block">Chưa nộp</div>
</div>
<div id="learner-live" class="sr-only" role="status" aria-live="polite"></div>
</section>

<section id="sec-studio" aria-labelledby="h-studio"><h2 id="h-studio">6. Studio thao tác không kéo thả</h2>
<button type="button" id="g-shortcut-anchor">Điểm neo trước studio (nhấn g để vào sơ đồ)</button>
<div id="studio-region" aria-label="Sơ đồ studio bàn phím">
<p id="studio-instructions">Chọn nút nguồn bằng Enter để bắt đầu nối cạnh bằng bàn phím.</p>
<div id="studio-nodes">
<button type="button" class="studio-node" data-node-id="ingress" aria-describedby="studio-instructions">Cổng vào (ingress)</button>
<button type="button" class="studio-node" data-node-id="app" aria-describedby="studio-instructions">Máy chủ ứng dụng (app)</button>
<button type="button" class="studio-node" data-node-id="db" aria-describedby="studio-instructions">Cơ sở dữ liệu (db)</button>
</div>
<div id="target-picker" role="group" aria-label="Chọn đích đặt cạnh" hidden></div>
<p id="studio-count">Số cạnh: 0</p>
<div id="studio-live" role="status" aria-live="polite" aria-atomic="true"></div>
</div></section>

<section id="sec-table" aria-labelledby="h-table"><h2 id="h-table">7. Điều hướng bảng bằng bàn phím</h2>
<div class="table-wrap"><table id="result-table" role="grid" aria-label="Bảng kết quả luyện tập">
<thead><tr><th scope="col" id="col-problem">Bài</th><th scope="col" id="col-score">Điểm</th><th scope="col" id="col-verdict">Kết quả</th></tr></thead>
<tbody>
<tr><th scope="row" id="row-r1" tabindex="0" aria-colindex="1">Tổng hai số</th><td tabindex="-1" aria-colindex="2" headers="row-r1 col-score">10</td><td tabindex="-1" aria-colindex="3" headers="row-r1 col-verdict">AC</td></tr>
<tr><th scope="row" id="row-r2" tabindex="-1" aria-colindex="1">Đường đi</th><td tabindex="-1" aria-colindex="2" headers="row-r2 col-score">7</td><td tabindex="-1" aria-colindex="3" headers="row-r2 col-verdict">WA</td></tr>
</tbody></table></div></section>

<section id="sec-poll" aria-labelledby="h-poll"><h2 id="h-poll">8. Polling chỉ thông báo thay đổi quan trọng</h2>
<div class="motion-box" id="motion-box" aria-hidden="true"></div>
<progress id="poll-progress" max="100" value="0"></progress>
<div id="poll-live" role="status" aria-live="polite" aria-atomic="true"></div>
</section>
</main>
<div id="cn-overlay-root"></div>
</div>
<script type="module" src="/harness-client.mjs"></script>
</body></html>`;
}

function positiveProbeHtml() {
    return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Positive tabindex probe</title><link rel="stylesheet" href="/harness.css"></head><body>
<main id="main-content"><h1>Probe tabindex dương</h1>
<button type="button" id="p-first">Đầu DOM</button>
<button type="button" id="p-pos10" tabindex="10">Tabindex 10</button>
<button type="button" id="p-pos2" tabindex="2">Tabindex 2</button>
<button type="button" id="p-disabled" disabled>Vô hiệu</button>
<button type="button" id="p-last">Cuối DOM</button>
</main><script>window.__ready = true;</script></body></html>`;
}

function workbenchProbeHtml() {
    return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Workbench keyboard probe</title><link rel="stylesheet" href="/harness.css"></head><body>
<div id="codenavi" class="cn-app"><main id="main"><h1>Workbench bàn phím</h1></main><div id="cn-overlay-root"></div></div>
<div id="kb-wb-host" style="width:1100px"></div>
<script type="module">
import { createSysDesignWorkbench } from '/src/components/system-design/workbench.mjs';
window.__pointerDragEvents = 0;
for (const t of ['pointerdown','mousedown','dragstart','dragover','drop']) window.addEventListener(t, () => { window.__pointerDragEvents += 1; }, true);
const problem = {
    problemId: 9301, title: 'Keyboard Graph', bestStars: 0,
    systemDesign: {
        allowedComponents: ['client_ingress', 'app_server', 'primary_db'],
        sla: { maxP95Ms: 200, maxMonthlyCostUsd: 500 },
        starterTopology: { nodes: [{ id: 'ingress', type: 'client_ingress' }, { id: 'app', type: 'app_server' }, { id: 'db', type: 'primary_db' }], edges: [] },
    },
};
window.__wb = createSysDesignWorkbench({ problem, getLocale: () => 'vi', onChange: () => {}, storageKey: 'a11y29-wb' });
document.querySelector('#kb-wb-host').append(window.__wb.root);
window.__wbReady = true;
</script></body></html>`;
}

function harnessClientJs() {
    return `
import * as model from '/src/domain/accessibility/focus-keymap-model.mjs';
import { createFocusTrap, setBackgroundInert, lockBackgroundScroll, focusableWithin } from '/src/core/ui/overlay.mjs';
import * as gd from '/src/domain/sysdesign/graph-document.mjs';

window.__model = model;
window.__inputCounts = { mouseClicks: 0, keyboardClicks: 0, pointerDown: 0, mouseDown: 0, dragStart: 0, drop: 0 };
window.addEventListener('click', (e) => { if (e.detail > 0) window.__inputCounts.mouseClicks += 1; else window.__inputCounts.keyboardClicks += 1; }, true);
window.addEventListener('pointerdown', () => { window.__inputCounts.pointerDown += 1; }, true);
window.addEventListener('mousedown', () => { window.__inputCounts.mouseDown += 1; }, true);
window.addEventListener('dragstart', () => { window.__inputCounts.dragStart += 1; }, true);
window.addEventListener('drop', () => { window.__inputCounts.drop += 1; }, true);

window.__describeEl = (el) => {
    const cs = getComputedStyle(el);
    let ancestorHidden = false;
    let ancestorInert = false;
    for (let p = el.parentElement; p; p = p.parentElement) {
        if (p.hasAttribute('hidden')) ancestorHidden = true;
        if (p.inert || p.hasAttribute('inert')) ancestorInert = true;
    }
    return {
        id: el.id || null,
        tagName: el.tagName,
        type: el.getAttribute('type') || '',
        tabIndex: el.tabIndex,
        disabled: el.disabled === true,
        hidden: el.hasAttribute('hidden'),
        hiddenAttr: el.hasAttribute('hidden'),
        ancestorHidden,
        ancestorInert,
        inert: el.inert === true,
        display: cs.display,
        visibility: cs.visibility,
        focusableNatively: el.matches('a[href],button,input,select,textarea'),
    };
};

// Icon accessible-name descriptors from real DOM.
window.__collectIconDescriptors = () => [...document.querySelectorAll('.icon-btn')].map((btn) => {
    const ids = (btn.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean);
    const clone = btn.cloneNode(true);
    clone.querySelectorAll('[aria-hidden="true"], svg').forEach((n) => n.remove());
    return {
        id: btn.id,
        isIconOnly: btn.getAttribute('data-icon-only') === 'true',
        ariaLabel: btn.getAttribute('aria-label'),
        ariaLabelledByTexts: ids.map((id) => document.getElementById(id)?.textContent || ''),
        labelText: '',
        visibleTextContent: clone.textContent,
        title: btn.getAttribute('title'),
        svgTitle: btn.querySelector('svg title')?.textContent || '',
    };
});
window.__detachedUnnamedIconDesc = () => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = '<svg aria-hidden="true"><circle cx="4" cy="4" r="3"/></svg>';
    const c = b.cloneNode(true);
    c.querySelectorAll('[aria-hidden="true"], svg').forEach((n) => n.remove());
    return { id: null, isIconOnly: true, ariaLabel: b.getAttribute('aria-label'), visibleTextContent: c.textContent, title: null };
};

// Validation error binding.
let errAlertMutations = 0;
const errBox = document.getElementById('title-error');
new MutationObserver((records) => { errAlertMutations += records.length; }).observe(errBox, { childList: true, characterData: true, subtree: true, attributes: true });
document.getElementById('err-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('title-input');
    input.setAttribute('aria-invalid', 'true');
    errBox.textContent = 'Tiêu đề không được để trống. Nhập ít nhất 3 ký tự.';
    document.getElementById('form-live').textContent = 'Có lỗi nhập liệu: Tiêu đề không được để trống.';
});
window.__describeError = () => {
    const input = document.getElementById('title-input');
    const tokens = (input.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean);
    return {
        inputId: input.id,
        ariaInvalid: input.getAttribute('aria-invalid'),
        ariaDescribedBy: input.getAttribute('aria-describedby'),
        describedTargets: tokens.map((id) => ({ id, text: document.getElementById(id)?.textContent || '' })),
        errorRole: errBox.getAttribute('role'),
        errorAriaLive: errBox.getAttribute('aria-live'),
        statusAriaLive: document.getElementById('form-live').getAttribute('aria-live'),
        errorText: errBox.textContent,
        alertMutations: errAlertMutations,
    };
};

window.__collectVerdicts = () => [...document.querySelectorAll('#verdict-row .verdict')].map((v) => {
    const cs = getComputedStyle(v);
    const sym = v.querySelector('.sym')?.textContent.trim() || '';
    return {
        id: v.getAttribute('data-verdict'),
        statusCode: v.getAttribute('data-verdict'),
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        symbolGlyph: sym,
        textLabel: v.textContent.replace(sym, '').trim(),
    };
});

// Tabs (automatic activation, roving tabindex, wrap).
const tabs = [...document.querySelectorAll('#mode-tabs [role="tab"]')];
let selectedTabIndex = 0;
function selectTab(index) {
    selectedTabIndex = model.nextRovingIndex(tabs.length, index, 0, true);
    tabs.forEach((t, i) => {
        const on = i === selectedTabIndex;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.setAttribute('tabindex', on ? '0' : '-1');
        document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    });
}
document.getElementById('mode-tabs').addEventListener('keydown', (ev) => {
    const act = model.resolveKeymapAction('tab', ev, { selectedIndex: selectedTabIndex });
    if (!act.preventDefault) return;
    ev.preventDefault();
    const cur = tabs.indexOf(document.activeElement);
    const base = cur === -1 ? selectedTabIndex : cur;
    if (act.action === 'moveTabNext' || act.action === 'moveTabPrev') {
        const ni = model.nextRovingIndex(tabs.length, base, act.delta, true);
        selectTab(ni);
        tabs[ni].focus();
    } else if (act.action === 'firstTab') {
        selectTab(0); tabs[0].focus();
    } else if (act.action === 'lastTab') {
        selectTab(tabs.length - 1); tabs[tabs.length - 1].focus();
    } else if (act.action === 'activateTab') {
        selectTab(cur === -1 ? selectedTabIndex : cur);
    }
});
window.__tabState = () => ({
    selectedIndex: selectedTabIndex,
    activeId: document.activeElement?.id || null,
    tabs: tabs.map((t) => ({ id: t.id, selected: t.getAttribute('aria-selected'), tabindex: t.getAttribute('tabindex'), panelHidden: document.getElementById(t.getAttribute('aria-controls')).hidden })),
});

// Modal built on clean HEAD overlay.mjs helpers + model keymap.
let modalHandle = null;
window.__modalMetrics = { openCount: 0, closeCount: 0, openerFocusEvents: 0 };
const openerBtn = document.getElementById('modal-opener');
openerBtn.addEventListener('focus', () => { window.__modalMetrics.openerFocusEvents += 1; });
function closeModalViaModel() {
    if (!modalHandle) return;
    const act = model.resolveKeymapAction('modal', { key: 'Escape' }, {});
    if (act.action !== 'closeModalAndRestoreFocus') return;
    const h = modalHandle;
    modalHandle = null;
    h.trap.deactivate();
    h.inertHandle.restore();
    h.scrollHandle.restore();
    document.removeEventListener('keydown', onModalDocKey, true);
    h.root.remove();
    window.__modalMetrics.closeCount += 1;
    if (act.restoreFocusCount === 1) openerBtn.focus();
}
function onModalDocKey(ev) {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    closeModalViaModel();
}
function openModalViaModel() {
    if (modalHandle) return;
    const root = document.createElement('div');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'a11y-dlg-title');
    root.style.cssText = 'position:fixed;inset:20% 20% auto 20%;background:#fff;border:2px solid #000;padding:16px;z-index:1000';
    root.innerHTML = '<h2 id="a11y-dlg-title">Hộp thoại cài đặt luyện tập</h2><p>Chọn chế độ xem phù hợp.</p><button type="button" id="dlg-btn-1">Đồng ý</button><button type="button" id="dlg-btn-2">Hủy</button>';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.id = 'dlg-close-x'; closeBtn.textContent = 'Đóng';
    closeBtn.addEventListener('click', () => closeModalViaModel());
    root.append(closeBtn);
    document.getElementById('cn-overlay-root').append(root);
    const trap = createFocusTrap(root, { scope: 'document' });
    const inertHandle = setBackgroundInert(root);
    const scrollHandle = lockBackgroundScroll(document.body);
    trap.activate();
    modalHandle = { root, trap, inertHandle, scrollHandle };
    window.__modalMetrics.openCount += 1;
    document.addEventListener('keydown', onModalDocKey, true);
    root.querySelector('#dlg-btn-1').focus();
}
openerBtn.addEventListener('click', openModalViaModel);
window.__modalState = () => ({
    open: Boolean(modalHandle),
    dialogCount: document.querySelectorAll('[role="dialog"]').length,
    activeId: document.activeElement?.id || null,
    activeTag: document.activeElement?.tagName || null,
    focusInsideDialog: Boolean(document.activeElement?.closest?.('[role="dialog"][aria-modal="true"]')),
    mainInert: Boolean(document.getElementById('main-content').inert),
    headerInert: Boolean(document.getElementById('site-header').inert),
    bodyScrollLocked: document.body.classList.contains('cn-modal-open'),
    activeIsOpener: document.activeElement === openerBtn,
    metrics: { ...window.__modalMetrics },
});

// Learner loop.
const searchInput = document.getElementById('learner-search');
const problemBtns = [...document.querySelectorAll('.problem-btn')];
const detailBox = document.getElementById('problem-detail');
const catalogBox = document.getElementById('learner-catalog');
const editor = document.getElementById('code-editor');
const exitHint = document.getElementById('editor-exit-hint');
const learnerLive = document.getElementById('learner-live');
const verdictBadge = document.getElementById('verdict-badge');
document.getElementById('editor-guidance').textContent = model.EDITOR_DEFAULT_GUIDANCE;
exitHint.textContent = '';

let editorExitArmed = false;
let originPid = null;
let originFocusReturns = 0;
let detailBackReturns = 0;
const pidByTitle = { p1: 'Tổng hai số', p2: 'Đường đi ngắn nhất', p3: 'Dãy con lớn nhất', p4: 'Đường bao lồi' };

function applyFilter() {
    const q = searchInput.value.trim().toLowerCase();
    let shown = 0;
    for (const b of problemBtns) {
        const match = !q || b.textContent.toLowerCase().includes(q);
        b.hidden = !match;
        if (match) shown += 1;
    }
    learnerLive.textContent = 'Tìm thấy ' + shown + ' bài phù hợp.';
    return shown;
}
searchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); applyFilter(); }
});
document.getElementById('filter-btn').addEventListener('click', applyFilter);

function openProblem(pid) {
    originPid = pid;
    detailBox.hidden = false;
    catalogBox.hidden = true;
    document.getElementById('detail-title').textContent = pidByTitle[pid] + ' — Chi tiết lỗi';
    editor.value = 'print(a)';
    editorExitArmed = false;
    exitHint.textContent = '';
    learnerLive.textContent = 'Đã mở bài ' + pidByTitle[pid] + '.';
    document.getElementById('detail-title').focus();
}
problemBtns.forEach((b) => b.addEventListener('click', () => openProblem(b.getAttribute('data-pid'))));

function runGrade() {
    const compact = editor.value.replace(/\\s+/g, '');
    const ok = compact === 'print(a+b)';
    verdictBadge.setAttribute('data-state', ok ? 'AC' : 'WA');
    verdictBadge.textContent = ok ? '✓ AC · Đạt' : '✕ WA · Sai đáp án';
    learnerLive.textContent = ok ? 'Kết quả nộp: AC — Đạt.' : 'Kết quả nộp: WA — Sai đáp án.';
    return ok ? 'AC' : 'WA';
}
document.getElementById('run-submit-btn').addEventListener('click', runGrade);

function closeDetailBack() {
    if (detailBox.hidden || !originPid) return;
    const target = document.querySelector('.problem-btn[data-pid="' + originPid + '"]');
    detailBox.hidden = true;
    catalogBox.hidden = false;
    detailBackReturns += 1;
    if (target) {
        let count = 0;
        const countFn = () => { count += 1; };
        target.addEventListener('focus', countFn);
        target.focus();
        target.removeEventListener('focus', countFn);
        originFocusReturns = count;
    }
}

function leaveEditor(direction) {
    const all = focusableWithin(document).filter((el) => !el.closest('[hidden]'));
    const idx = all.indexOf(editor);
    let nextEl = null;
    if (idx !== -1) nextEl = direction < 0 ? all[idx - 1] : all[idx + 1];
    editorExitArmed = false;
    exitHint.textContent = '';
    if (nextEl) nextEl.focus();
    learnerLive.textContent = 'Đã thoát trình soạn thảo.';
}

editor.addEventListener('blur', () => { editorExitArmed = false; });
editor.addEventListener('keydown', (ev) => {
    const act = model.resolveKeymapAction('editor', ev, { exitArmed: editorExitArmed });
    if (!act.preventDefault) { editorExitArmed = act.exitArmed === true; return; }
    ev.preventDefault();
    editorExitArmed = act.exitArmed === true;
    if (act.action === 'submitOrRun') { runGrade(); return; }
    if (act.action === 'armEditorExit') {
        exitHint.textContent = act.announcement;
        learnerLive.textContent = act.announcement;
        return;
    }
    if (act.action === 'exitEditorNext' || act.action === 'exitEditorPrev') {
        leaveEditor(act.direction);
        return;
    }
    if (act.action === 'indentCode' || act.action === 'outdentCode') {
        const s = editor.selectionStart;
        const e = editor.selectionEnd;
        editor.setRangeText('  ', s, e, 'end');
    }
});
detailBox.addEventListener('keydown', (ev) => {
    if (ev.target === editor) return;
    if (ev.key === 'Escape') { ev.preventDefault(); closeDetailBack(); }
});
document.getElementById('back-to-list-btn').addEventListener('click', closeDetailBack);
document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (!typing && ((ev.key === '/' && !ev.ctrlKey && !ev.metaKey) || ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k'))) {
        ev.preventDefault();
        searchInput.focus();
    }
});
window.__learnerState = () => ({
    activeId: document.activeElement?.id || null,
    activeTag: document.activeElement?.tagName || null,
    activePid: document.activeElement?.getAttribute?.('data-pid') || null,
    searchValue: searchInput.value,
    visibleProblemIds: problemBtns.filter((b) => !b.hidden).map((b) => b.getAttribute('data-pid')),
    detailHidden: detailBox.hidden,
    catalogHidden: catalogBox.hidden,
    editorExitArmed,
    editorExitHintVisible: exitHint.textContent.trim().length > 0,
    editorExitHintText: exitHint.textContent,
    editorGuidanceText: document.getElementById('editor-guidance').textContent,
    editorValue: editor.value,
    learnerLiveText: learnerLive.textContent,
    verdictText: verdictBadge.textContent,
    verdictCode: verdictBadge.getAttribute('data-state'),
    originPid,
    originFocusReturns,
    detailBackReturns,
    activeInsideMain: document.getElementById('main-content').contains(document.activeElement),
});

// Studio non-drag placement using model reducer + clean graph-document.mjs.
const NODE_LABELS = { ingress: 'Cổng vào (ingress)', app: 'Máy chủ ứng dụng (app)', db: 'Cơ sở dữ liệu (db)' };
const NODE_ORDER = ['ingress', 'app', 'db'];
let studioDoc = gd.createGraphDocument({ nodes: NODE_ORDER.map((id) => ({ id, type: 'app_server' })), edges: [] });
let studioSession = model.createKeyboardPlacementSession();
let studioOrderLog = [];
let studioMutRecords = 0;
window.__studioSourceFocusCount = 0;
const studioLive = document.getElementById('studio-live');
const pickerBox = document.getElementById('target-picker');
new MutationObserver((recs) => { studioMutRecords += recs.length; }).observe(studioLive, { childList: true, characterData: true, subtree: true });

document.querySelectorAll('.studio-node').forEach((btn) => {
    btn.addEventListener('focus', (ev) => {
        if (window.__countSourceFocus) window.__studioSourceFocusCount += 1;
        void ev;
    });
});
function candidatesFor(sourceId) {
    return NODE_ORDER.filter((id) => id !== sourceId).map((id) => ({ id, label: NODE_LABELS[id] }));
}
function renderCandidates(sourceId) {
    pickerBox.innerHTML = '';
    for (const c of candidatesFor(sourceId)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'target-cand';
        b.setAttribute('data-cand-id', c.id);
        b.textContent = 'Đặt tới: ' + c.label;
        pickerBox.append(b);
    }
    pickerBox.hidden = false;
}
function applyStudioResult(res) {
    studioSession = res.state;
    for (const a of res.announcements) {
        studioOrderLog.push({ order: studioOrderLog.length, kind: a.kind, text: a.text, beforeDrop: Boolean(a.beforeDrop), afterDrop: Boolean(a.afterDrop), cancelled: Boolean(a.cancelled) });
        studioLive.textContent = a.text;
    }
    for (const eff of res.effects) {
        if (eff.type === 'FOCUS_CANDIDATE') {
            const btn = pickerBox.querySelector('[data-cand-id="' + eff.candidateId + '"]');
            if (btn) btn.focus();
        } else if (eff.type === 'PLACE_EDGE') {
            studioDoc = gd.addEdge(studioDoc, eff.edge);
            document.getElementById('studio-count').textContent = 'Số cạnh: ' + studioDoc.semantic.edges.length;
        } else if (eff.type === 'UNDO_PLACEMENT' && eff.removed) {
            studioDoc = gd.undo(studioDoc);
            document.getElementById('studio-count').textContent = 'Số cạnh: ' + studioDoc.semantic.edges.length;
        }
    }
    if (studioSession.phase === 'idle') {
        pickerBox.hidden = true;
        pickerBox.innerHTML = '';
        if (studioSession.sourceId) {
            const src = document.querySelector('.studio-node[data-node-id="' + studioSession.sourceId + '"]');
            if (src && res.effects.some((e) => e.returnFocusTo || e.type === 'CANCEL_PLACEMENT')) src.focus();
        }
    }
}
function onStudioKey(ev, sourceBtn) {
    const keyInput = { key: ev.key, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey, shiftKey: ev.shiftKey, altKey: ev.altKey };
    const preview = model.resolveKeymapAction('studio', keyInput, studioSession);
    if (preview.action === 'focusStudioGraph') {
        ev.preventDefault();
        document.querySelector('.studio-node[data-node-id="ingress"]').focus();
        return;
    }
    if (preview.action === 'toggleWireTool') {
        ev.preventDefault();
        learnerLive.textContent = 'Công cụ nối dây studio đã chuyển trạng thái (không kéo thả).';
        return;
    }
    if (!preview.preventDefault && preview.action === 'none') return;
    if (preview.preventDefault) ev.preventDefault();
    const sid = sourceBtn ? sourceBtn.getAttribute('data-node-id') : (studioSession.sourceId || document.activeElement?.getAttribute?.('data-node-id'));
    let res;
    if (preview.action === 'selectSourceForPlacement') {
        if (!sid) return;
        renderCandidates(sid);
        res = model.reduceKeyboardPlacement(studioSession, { type: 'SELECT_SOURCE', sourceId: sid, sourceLabel: NODE_LABELS[sid], candidates: candidatesFor(sid) });
    } else {
        res = model.reduceKeyboardPlacement(studioSession, { type: 'KEY', keyInput });
    }
    applyStudioResult(res);
}
document.getElementById('studio-region').addEventListener('keydown', (ev) => {
    if (ev.key === 'g' || ev.key === 'G') return;
    const btn = ev.target.closest('.studio-node');
    onStudioKey(ev, btn);
});
document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if ((ev.key === 'g' || ev.key === 'G') && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        onStudioKey(ev, null);
    }
});
window.__studioState = () => ({
    phase: studioSession.phase,
    sourceId: studioSession.sourceId,
    candidateIds: [...pickerBox.querySelectorAll('.target-cand')].map((b) => b.getAttribute('data-cand-id')),
    edgeCount: studioDoc.semantic.edges.length,
    edges: studioDoc.semantic.edges.map((e) => ({ from: e.from, to: e.to, kind: e.kind })),
    activeTag: document.activeElement?.tagName || null,
    activeId: document.activeElement?.id || null,
    activeNodeId: document.activeElement?.getAttribute?.('data-node-id') || null,
    activeCandId: document.activeElement?.getAttribute?.('data-cand-id') || null,
    insideStudio: document.getElementById('studio-region').contains(document.activeElement),
    liveText: studioLive.textContent,
    orderLog: studioOrderLog.map((e) => ({ ...e })),
    liveMutationRecords: studioMutRecords,
});

// Table roving cell navigation using model.moveTableCell.
const table = document.getElementById('result-table');
const cellMatrix = [
    [document.getElementById('row-r1'), ...table.querySelectorAll('tbody tr:nth-child(1) td')],
    [document.getElementById('row-r2'), ...table.querySelectorAll('tbody tr:nth-child(2) td')],
];
let tablePos = { row: 0, col: 0 };
table.addEventListener('keydown', (ev) => {
    const next = model.moveTableCell(tablePos, ev.key, { rowCount: 2, colCount: 3 });
    if (!next.handled) return;
    ev.preventDefault();
    tablePos = { row: next.row, col: next.col };
    cellMatrix.flat().forEach((c) => c.setAttribute('tabindex', '-1'));
    const target = cellMatrix[tablePos.row][tablePos.col];
    target.setAttribute('tabindex', '0');
    target.focus();
});
window.__tableState = () => {
    const a = document.activeElement;
    const isRowHeader = a?.getAttribute('scope') === 'row';
    const rowIdx = cellMatrix.findIndex((r) => r.includes(a));
    const colIdx = rowIdx >= 0 ? cellMatrix[rowIdx].indexOf(a) : -1;
    const rowHeader = rowIdx >= 0 ? cellMatrix[rowIdx][0].textContent.trim() : '';
    const colId = ['col-problem', 'col-score', 'col-verdict'][colIdx] || '';
    const colHeader = document.getElementById(colId)?.textContent.trim() || '';
    const rowHeaderId = rowIdx >= 0 ? cellMatrix[rowIdx][0].id : '';
    const declaredHeaders = (a?.getAttribute('headers') || '').split(/\\s+/).filter(Boolean);
    const expectedHeaders = isRowHeader ? [colId] : [rowHeaderId, 'col-' + (colIdx === 1 ? 'score' : colIdx === 2 ? 'verdict' : 'problem')];
    const allThScopeCol = [...table.querySelectorAll('thead th')].every((th) => th.getAttribute('scope') === 'col');
    return {
        activeId: a?.id || null,
        rowIndex: rowIdx,
        colIndex: colIdx,
        colIndexAttr: a?.getAttribute('aria-colindex') || null,
        declaredHeaders,
        expectedHeaders,
        headersResolve: declaredHeaders.length > 0 && declaredHeaders.every((id) => Boolean(document.getElementById(id))),
        headerMetadataText: rowHeader + ' | ' + colHeader + ' | ' + (a?.textContent || '').trim(),
        allThScopeCol,
        tabindexZeroCount: [...table.querySelectorAll('tr > th, td')].filter((c) => c.getAttribute('tabindex') === '0').length,
    };
};

// Polling live region throttling via model.reducePollAnnouncement.
let pollState = { lastSignature: null, lastMessage: '', announcements: [] };
window.__pollMetrics = { batches: 0, records: 0, texts: [] };
const pollLive = document.getElementById('poll-live');
new MutationObserver((records) => {
    window.__pollMetrics.batches += 1;
    window.__pollMetrics.records += records.length;
    window.__pollMetrics.texts.push(pollLive.textContent);
}).observe(pollLive, { childList: true, characterData: true, subtree: true });
window.__runPollSample = (sample) => {
    const res = model.reducePollAnnouncement(pollState, sample);
    pollState = res.state;
    document.getElementById('poll-progress').value = sample.progress || 0;
    if (res.announce) pollLive.textContent = res.message;
    return { announce: res.announce, message: res.message, liveText: pollLive.textContent };
};
window.__pollMetricsRead = () => ({
    metrics: { batches: window.__pollMetrics.batches, records: window.__pollMetrics.records, texts: [...window.__pollMetrics.texts] },
    progressValue: document.getElementById('poll-progress').value,
    liveText: pollLive.textContent,
    liveAriaLive: pollLive.getAttribute('aria-live'),
    liveRole: pollLive.getAttribute('role'),
});

// Heading list + motion metrics.
window.__headings = () => [...document.querySelectorAll('header h1, main h1, main h2, main h3, header h2, header h3')]
    .filter((h) => !h.closest('[hidden]'))
    .map((h) => ({ tag: h.tagName, level: Number(h.tagName.slice(1)), text: h.textContent.trim() }));
window.__motionMetrics = () => {
    const cs = getComputedStyle(document.getElementById('motion-box'));
    return { reduceMatches: matchMedia('(prefers-reduced-motion: reduce)').matches, animationName: cs.animationName, animationDuration: cs.animationDuration, transitionDuration: cs.transitionDuration };
};
window.__ready = true;
`;
}

async function attachVirtualRoutes(context, rootDir) {
    const webSrcRoot = resolve(rootDir, 'apps/web/src');
    await context.route('**/*', async (route) => {
        const reqUrl = route.request().url();
        const url = new URL(reqUrl);
        if (url.origin !== VIRTUAL_ORIGIN) return route.abort('blockedbyclient');
        const pathname = decodeURIComponent(url.pathname);
        if (pathname === '/harness.html') {
            const body = url.searchParams.get('probe') === 'positive' ? positiveProbeHtml() : mainHarnessHtml();
            return route.fulfill({ status: 200, contentType: MIME['.html'], body });
        }
        if (pathname === '/workbench-probe.html') return route.fulfill({ status: 200, contentType: MIME['.html'], body: workbenchProbeHtml() });
        if (pathname === '/harness.css') return route.fulfill({ status: 200, contentType: MIME['.css'], body: CSS_TEXT });
        if (pathname === '/harness-client.mjs') return route.fulfill({ status: 200, contentType: MIME['.mjs'], body: harnessClientJs() });
        if (pathname === '/src/domain/accessibility/focus-keymap-model.mjs') {
            const file = resolve(rootDir, ...MODEL_REL.split('/'));
            return route.fulfill({ status: 200, contentType: MIME['.mjs'], body: readFileSync(file) });
        }
        if (pathname.startsWith('/src/')) {
            const rel = pathname.slice('/src/'.length);
            const file = resolve(webSrcRoot, rel);
            if (!file.startsWith(webSrcRoot)) return route.fulfill({ status: 403, body: 'forbidden' });
            try {
                const body = readFileSync(file);
                return route.fulfill({ status: 200, contentType: MIME[extname(file)] || 'application/octet-stream', body });
            } catch {
                return route.fulfill({ status: 404, body: 'not found' });
            }
        }
        return route.fulfill({ status: 404, body: 'not found' });
    });
}

async function openHarnessPage(context, allPageErrors, path = '/harness.html') {
    const page = await context.newPage();
    page.on('pageerror', (err) => allPageErrors.push(String(err.message || err)));
    await page.goto(VIRTUAL_ORIGIN + path, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
    return page;
}

async function activeInfo(page) {
    return page.evaluate(() => ({
        id: document.activeElement?.id || null,
        tag: document.activeElement?.tagName || null,
        pid: document.activeElement?.getAttribute?.('data-pid') || null,
        nodeId: document.activeElement?.getAttribute?.('data-node-id') || null,
    }));
}

async function tabUntil(page, predicateSource, arg = null, maxTabs = 250) {
    for (let i = 0; i < maxTabs; i += 1) {
        const found = await page.evaluate(({ src, a }) => {
            const fn = new Function('el', 'arg', `return (${src})(el, arg);`);
            const el = document.activeElement;
            return el ? Boolean(fn(el, a)) : false;
        }, { src: predicateSource, a: arg });
        if (found) return { found: true, tabsPressed: i, active: await activeInfo(page) };
        await page.keyboard.press('Tab');
    }
    return { found: false, tabsPressed: maxTabs, active: await activeInfo(page) };
}

function durationSeconds(cssValue) {
    const first = String(cssValue || '0s').split(',')[0].trim();
    if (first.endsWith('ms')) return Math.round(parseFloat(first) / 10) / 100;
    return Math.round(parseFloat(first) * 1000) / 1000;
}

async function measureFocusHeadingsIconsErrorNonColor(context, allPageErrors, model) {
    const page = await openHarnessPage(context, allPageErrors);
    const initialTag = await page.evaluate(() => document.activeElement?.tagName || null);

    const skipRectBefore = await page.locator('#skip-link').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
    });
    await page.keyboard.press('Tab');
    const afterFirstTab = await activeInfo(page);
    const skipRectFocus = await page.locator('#skip-link').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height), computedVisibility: getComputedStyle(el).visibility };
    });
    const visibleOnFocus = skipRectFocus.top >= 0 && skipRectFocus.left >= 0 && skipRectFocus.width > 0 && skipRectFocus.height > 0 && skipRectFocus.computedVisibility !== 'hidden';
    await page.keyboard.press('Enter');
    await page.waitForTimeout(30);
    const afterSkipActivate = await page.evaluate(() => ({
        activeId: document.activeElement?.id || null,
        activeTag: document.activeElement?.tagName || null,
        hash: location.hash,
        isMain: document.activeElement?.id === 'main-content',
    }));
    const tabTrail = [{ step: 'afterSkipEnter', activeId: afterSkipActivate.activeId }];
    for (let i = 0; i < 3; i += 1) {
        await page.keyboard.press('Tab');
        const info = await activeInfo(page);
        tabTrail.push({ step: `main-tab-${i + 1}`, activeId: info.id });
    }
    const mainNextTabId = tabTrail[1].activeId;
    const nextInsideMain = await page.evaluate((id) => Boolean(document.getElementById(id)?.closest('#main-content')), tabTrail[1].activeId);
    const probeIds = ['fo-a', 'fo-b', 'fo-disabled', 'fo-neg', 'fo-inert', 'fo-hidden-attr', 'fo-display-none', 'fo-vis-hidden', 'fo-c'];
    const descriptors = await page.evaluate((ids) => ids.map((id) => window.__describeEl(document.getElementById(id))), probeIds);
    const modelOrder = model.computeFocusOrder(descriptors);
    const browserProbeOrder = [tabTrail[1].activeId, tabTrail[2].activeId, tabTrail[3].activeId];
    const skipTargetMeta = await page.evaluate(() => {
        const m = document.getElementById('main-content');
        return { id: m.id, tagName: m.tagName, tabIndex: m.tabIndex, isMainLandmark: true, focusableNatively: true };
    });
    const matchCount = await page.evaluate(() => document.querySelectorAll('#main-content').length);
    const skipValidation = model.validateSkipLink({
        href: '#main-content',
        target: skipTargetMeta,
        targetMatchCount: matchCount,
        firstTabStop: afterFirstTab.id === 'skip-link',
        visibleOnFocus,
        nextFocusInsideMain: mainNextTabId === 'fo-a' && nextInsideMain,
    });

    const headings = await page.evaluate(() => window.__headings());
    const headingCheck = model.checkHeadingsHierarchy(headings);

    const iconDescriptors = await page.evaluate(() => window.__collectIconDescriptors());
    const iconCheck = model.checkIconAccessibleName(iconDescriptors);
    const unnamedControl = model.checkIconAccessibleName([await page.evaluate(() => window.__detachedUnnamedIconDesc())]);
    const axRoleNames = {};
    for (const name of ['Lưu nháp', 'Xóa mục', 'Phóng to sơ đồ', 'Lọc danh sách']) {
        axRoleNames[name] = await page.getByRole('button', { name, exact: true }).count();
    }

    const verdictDescriptors = await page.evaluate(() => window.__collectVerdicts());
    const nonColorCheck = model.checkNonColorStatusEncoding(verdictDescriptors);
    const nonColorResult = {
        ok: nonColorCheck.ok,
        badgeCount: verdictDescriptors.length,
        allHaveNonColorChannel: nonColorCheck.allHaveNonColorChannel,
        signaturesDistinct: nonColorCheck.signaturesDistinct,
        badges: verdictDescriptors.map((v) => ({ id: v.id, color: v.color, backgroundColor: v.backgroundColor, textLabel: v.textLabel, symbolGlyph: v.symbolGlyph })),
        colorIndependenceNote: 'Signature textLabel|symbolGlyph khong dung color/backgroundColor; 5 trang thai co 5 chu ky chu khac nhau.',
    };

    const normalMotion = await page.evaluate(() => window.__motionMetrics());

    const toInput = await tabUntil(page, '(el) => el.id === "title-input"');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(30);
    const errorDesc = await page.evaluate(() => window.__describeError());
    const errorCheck = model.validateErrorAnnouncement(errorDesc);

    const focusResult = {
        ok: initialTag === 'BODY' && skipValidation.ok && modelOrder.order.join(',') === browserProbeOrder.join(',') && modelOrder.order.join(',') === 'fo-a,fo-b,fo-c' && modelOrder.matchesDomOrder,
        initialActiveTag: initialTag,
        skipLink: {
            ...skipValidation,
            rectBeforeFocus: skipRectBefore,
            rectOnFocus: { top: skipRectFocus.top, left: skipRectFocus.left, width: skipRectFocus.width, height: skipRectFocus.height },
            afterActivate: afterSkipActivate,
            nextTabActiveId: mainNextTabId,
        },
        probeTabTrail: browserProbeOrder,
        modelFocusOrder: modelOrder.order,
        modelSkipped: modelOrder.skipped,
        modelMatchesBrowser: modelOrder.order.join(',') === browserProbeOrder.join(','),
        positiveTabIndexCount: modelOrder.positiveTabIndexCount,
        tabTrailFull: tabTrail,
    };

    await page.close();
    return {
        focusSkip: focusResult,
        headings: { ok: headingCheck.ok, ...headingCheck, source: 'Chromium h1-h3 DOM visible outline' },
        icons: {
            ok: iconCheck.ok && unnamedControl.ok === false && Object.values(axRoleNames).every((n) => n === 1),
            ...iconCheck,
            axRoleExactNameCounts: axRoleNames,
            negativeControlUnnamedFlagged: unnamedControl.iconOnlyUnnamedCount === 1 && !unnamedControl.ok,
        },
        errorAnnouncement: {
            ok: errorCheck.ok && errorDesc.alertMutations >= 1,
            ...errorCheck,
            ariaDescribedBy: errorDesc.ariaDescribedBy,
            ariaInvalid: errorDesc.ariaInvalid,
            errorRole: errorDesc.errorRole,
            errorText: errorDesc.errorText,
            alertMutationRecordsObserved: errorDesc.alertMutations,
            tabToInputFound: toInput.found,
        },
        nonColor: nonColorResult,
        normalMotionControl: {
            reduceMatches: normalMotion.reduceMatches,
            animationDurationSec: durationSeconds(normalMotion.animationDuration),
            transitionDurationSec: durationSeconds(normalMotion.transitionDuration),
            rawAnimationDuration: normalMotion.animationDuration,
            rawTransitionDuration: normalMotion.transitionDuration,
        },
    };
}

async function measurePositiveTabindex(context, allPageErrors, model) {
    const page = await openHarnessPage(context, allPageErrors, '/harness.html?probe=positive');
    const tabIds = [];
    for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press('Tab');
        tabIds.push(await page.evaluate(() => document.activeElement?.id || null));
    }
    const ids = ['p-first', 'p-pos10', 'p-pos2', 'p-disabled', 'p-last'];
    const descs = await page.evaluate((arr) => arr.map((id) => {
        const el = document.getElementById(id);
        return { id: el.id, tagName: el.tagName, tabIndex: el.tabIndex, disabled: el.disabled, hidden: el.hasAttribute('hidden'), display: getComputedStyle(el).display, visibility: getComputedStyle(el).visibility, focusableNatively: true };
    }), ids);
    const computed = model.computeFocusOrder(descs);
    await page.close();
    const expected = ['p-pos2', 'p-pos10', 'p-first', 'p-last'];
    return {
        ok: tabIds.join(',') === expected.join(',') && computed.order.join(',') === expected.join(',') && computed.positiveTabIndexCount === 2 && !computed.matchesDomOrder,
        browserTabOrder: tabIds,
        modelOrder: computed.order,
        positiveTabIndexCount: computed.positiveTabIndexCount,
        skipped: computed.skipped,
        matchesDomOrder: computed.matchesDomOrder,
    };
}

async function measureTabsAndModal(context, allPageErrors) {
    const page = await openHarnessPage(context, allPageErrors);
    const toTab = await tabUntil(page, '(el) => el.id === "tab-1"');
    assert.ok(toTab.found, 'Tab reached tab-1');
    const steps = [];
    const record = async (label) => { steps.push({ label, state: await page.evaluate(() => window.__tabState()) }); };
    await record('initial');
    const keys = ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'End', 'Home'];
    for (const k of keys) {
        await page.keyboard.press(k);
        await record(`key:${k}`);
    }
    await page.keyboard.press('Tab');
    await record('key:Tab-leave-tablist');
    await page.keyboard.press('Shift+Tab');
    await record('key:ShiftTab-return-tablist');

    const expectedSequence = [
        ['initial', 0, 'tab-1'],
        ['key:ArrowRight', 1, 'tab-2'],
        ['key:ArrowRight', 2, 'tab-3'],
        ['key:ArrowRight', 0, 'tab-1'],
        ['key:ArrowLeft', 2, 'tab-3'],
        ['key:End', 2, 'tab-3'],
        ['key:Home', 0, 'tab-1'],
    ];
    const tabsCoreOk = expectedSequence.every(([, selIdx, activeId], idx) => {
        const s = steps[idx]?.state;
        return s && s.selectedIndex === selIdx && s.activeId === activeId &&
            s.tabs.filter((t) => t.tabindex === '0').length === 1 &&
            s.tabs[selIdx].tabindex === '0' && s.tabs[selIdx].selected === 'true' &&
            s.tabs.every((t, i) => t.panelHidden === (i !== selIdx));
    });
    const leaveStep = steps.find((x) => x.label === 'key:Tab-leave-tablist')?.state;
    const backStep = steps.find((x) => x.label === 'key:ShiftTab-return-tablist')?.state;
    const tabsResult = {
        ok: tabsCoreOk && leaveStep?.activeId === 'panel-1-btn' && backStep?.activeId === 'tab-1',
        activationMode: 'automatic',
        wrapAround: true,
        expectedSequenceMatched: tabsCoreOk,
        tabFromSelectedTabWentToPanelButton: leaveStep?.activeId === 'panel-1-btn',
        shiftTabReturnedToRovingSelectedTab: backStep?.activeId === 'tab-1',
        steps: steps.map((s) => ({ label: s.label, selectedIndex: s.state.selectedIndex, activeId: s.state.activeId, tabIndexes: s.state.tabs.map((t) => t.tabindex) })),
    };

    const toOpener = await tabUntil(page, '(el) => el.id === "modal-opener"');
    assert.ok(toOpener.found, 'Tab reached modal opener');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"][aria-modal="true"]');
    const openState = await page.evaluate(() => window.__modalState());

    const tabTrail = [];
    for (let i = 0; i < 5; i += 1) {
        await page.keyboard.press('Tab');
        const s = await page.evaluate(() => window.__modalState());
        tabTrail.push({ activeId: s.activeId, focusInsideDialog: s.focusInsideDialog });
    }
    const shiftTrail = [];
    for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press('Shift+Tab');
        const s = await page.evaluate(() => window.__modalState());
        shiftTrail.push({ activeId: s.activeId, focusInsideDialog: s.focusInsideDialog });
    }
    const wrapState = await page.evaluate(() => window.__modalState());
    await page.evaluate(() => { window.__modalMetrics.openerFocusEvents = 0; });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"]', { state: 'detached' });
    const afterEsc = await page.evaluate(() => window.__modalState());
    await page.keyboard.press('Escape');
    const afterSecondEsc = await page.evaluate(() => window.__modalState());

    const modalResult = {
        ok: openState.open && openState.focusInsideDialog && openState.mainInert && openState.headerInert && openState.bodyScrollLocked &&
            [...tabTrail, ...shiftTrail].every((s) => s.focusInsideDialog) &&
            afterEsc.dialogCount === 0 && afterEsc.activeIsOpener && afterEsc.metrics.closeCount === 1 && afterEsc.metrics.openerFocusEvents === 1 &&
            !afterEsc.mainInert && !afterEsc.headerInert && !afterEsc.bodyScrollLocked &&
            afterSecondEsc.activeIsOpener && afterSecondEsc.metrics.closeCount === 1,
        roles: { role: 'dialog', ariaModal: 'true' },
        openState: {
            focusInsideDialog: openState.focusInsideDialog,
            activeId: openState.activeId,
            mainInert: openState.mainInert,
            headerInert: openState.headerInert,
            bodyScrollLocked: openState.bodyScrollLocked,
            openCount: openState.metrics.openCount,
        },
        tabTrailInsideModalCount: tabTrail.length,
        shiftTabTrailInsideModalCount: shiftTrail.length,
        allTabAndShiftTabTrapped: [...tabTrail, ...shiftTrail].every((s) => s.focusInsideDialog),
        lastTabActiveIdBeforeEscape: wrapState.activeId,
        afterEscape: {
            dialogCount: afterEsc.dialogCount,
            activeIsOpener: afterEsc.activeIsOpener,
            closeCount: afterEsc.metrics.closeCount,
            openerFocusEvents: afterEsc.metrics.openerFocusEvents,
            mainInert: afterEsc.mainInert,
            scrollLocked: afterEsc.bodyScrollLocked,
        },
        afterSecondEscape: {
            activeIsOpener: afterSecondEsc.activeIsOpener,
            closeCount: afterSecondEsc.metrics.closeCount,
        },
        overlayModule: 'apps/web/src/core/ui/overlay.mjs (clean HEAD): createFocusTrap + setBackgroundInert + lockBackgroundScroll',
    };
    await page.close();
    return { tabs: tabsResult, modal: modalResult };
}

async function measureLearnerLoop(context, allPageErrors, model) {
    const page = await openHarnessPage(context, allPageErrors);
    const steps = [];
    const snap = async (step) => {
        const s = await page.evaluate(() => window.__learnerState());
        steps.push({
            step,
            activeId: s.activeId,
            activeTag: s.activeTag,
            activePid: s.activePid,
            detailHidden: s.detailHidden,
            editorExitArmed: s.editorExitArmed,
            verdictCode: s.verdictCode,
            liveText: s.learnerLiveText,
        });
        return s;
    };
    await snap('initial');
    await page.keyboard.press('/');
    const sSearch = await snap('slash-focus-search');
    await page.keyboard.type('đường');
    await page.keyboard.press('Enter');
    const sFiltered = await snap('enter-filter');
    const toP2 = await tabUntil(page, '(el) => el.getAttribute("data-pid") === "p2"');
    const sItem = await snap('tab-to-origin-item');
    await page.keyboard.press('Enter');
    const sOpened = await snap('enter-open-problem');
    const toEditor = await tabUntil(page, '(el) => el.id === "code-editor"');
    await snap('tab-to-editor');
    await page.keyboard.press('Tab');
    const sIndent = await snap('plain-tab-indent');
    await page.keyboard.press('Control+Enter');
    const sWa = await snap('ctrl-enter-grade-wa');
    await page.keyboard.press('Escape');
    const sEsc = await snap('escape-arm-editor-exit');
    await page.keyboard.press('Tab');
    const sExit = await snap('tab-after-escape-leaves-editor');
    await page.keyboard.press('Shift+Tab');
    await snap('shift-tab-reenter-editor');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('print(a + b)');
    await page.keyboard.press('Control+Enter');
    const sAc = await snap('ctrl-enter-grade-ac');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    await snap('second-escape-tab-exit');
    const toBack = await tabUntil(page, '(el) => el.id === "back-to-list-btn"');
    await page.keyboard.press('Escape');
    const sBack = await snap('escape-return-to-origin-item');
    const inputCounts = await page.evaluate(() => window.__inputCounts);
    await page.close();

    const unexpectedBodySteps = steps.slice(1).filter((st) => st.activeTag === 'BODY').map((st) => st.step);
    const checks = {
        slashFocusesSearch: sSearch.activeId === 'learner-search',
        filterNarrowsList: sFiltered.searchValue === 'đường' && sFiltered.visibleProblemIds.join(',') === 'p2,p4',
        tabReachesMatchingItem: toP2.found && sItem.activePid === 'p2',
        enterOpensDetail: toP2.found && sOpened.detailHidden === false && sOpened.catalogHidden === true && sOpened.originPid === 'p2' && sOpened.activeId === 'detail-title',
        plainTabIndentsAndStaysInEditor: sIndent.activeId === 'code-editor' && sIndent.editorValue.startsWith('  ') && sIndent.editorValue.trim() === 'print(a)',
        ctrlEnterSubmitsWa: sWa.verdictCode === 'WA' && sWa.verdictText.includes('Sai'),
        escapeShowsExitGuidance: sEsc.editorExitArmed && sEsc.editorExitHintVisible && sEsc.editorExitHintText === model.EDITOR_ESCAPE_GUIDANCE,
        escapeThenTabExitsEditor: sExit.activeId === 'after-editor-btn' && !sExit.editorExitArmed,
        shiftTabReentersEditor: steps.find((x) => x.step === 'shift-tab-reenter-editor')?.activeId === 'code-editor',
        ctrlEnterGradesAcAfterFix: sAc.verdictCode === 'AC' && sAc.verdictText.includes('Đạt') && sAc.learnerLiveText.includes('AC'),
        escapeReturnsFocusToOriginExactlyOnce: toBack.found && sBack.detailHidden === true && sBack.activePid === 'p2' && sBack.originFocusReturns === 1,
        searchFilterPreservedOnReturn: sBack.searchValue === 'đường' && sBack.visibleProblemIds.join(',') === 'p2,p4',
        neverBodyFocusInLoop: unexpectedBodySteps.length === 0,
        zeroPointerOrDragOrMouseClick: inputCounts.mouseClicks === 0 && inputCounts.pointerDown === 0 && inputCounts.mouseDown === 0 && inputCounts.dragStart === 0 && inputCounts.drop === 0,
    };
    return {
        ok: Object.values(checks).every(Boolean),
        checks,
        unexpectedBodyFocusCount: unexpectedBodySteps.length,
        unexpectedBodySteps,
        inputCounts,
        keymapEditorContrast: {
            plainTabStayedInEditor: checks.plainTabIndentsAndStaysInEditor,
            ctrlEnterChordSubmitted: checks.ctrlEnterSubmitsWa && checks.ctrlEnterGradesAcAfterFix,
            escapeThenTabExited: checks.escapeThenTabExitsEditor,
        },
        steps,
    };
}

async function measureStudioNonDrag(context, allPageErrors) {
    const page = await openHarnessPage(context, allPageErrors);
    const toAnchor = await tabUntil(page, '(el) => el.id === "g-shortcut-anchor"');
    assert.ok(toAnchor.found, 'Tab reached g-shortcut-anchor');
    await page.keyboard.press('g');
    const afterG = await page.evaluate(() => window.__studioState());
    await page.evaluate(() => { window.__studioSourceFocusCount = 0; window.__countSourceFocus = true; });

    // Cycle 1: Enter source -> ArrowRight (db) -> ArrowLeft (app) -> Space place -> Ctrl+z undo.
    await page.keyboard.press('Enter');
    const sPicking = await page.evaluate(() => window.__studioState());
    await page.keyboard.press('ArrowRight');
    const sArrowDb = await page.evaluate(() => window.__studioState());
    await page.keyboard.press('ArrowLeft');
    const sArrowApp = await page.evaluate(() => window.__studioState());
    await page.keyboard.press(' ');
    const sPlaceSpace = await page.evaluate(() => window.__studioState());
    const beforeDropOrdersSpace = sPlaceSpace.orderLog.filter((e) => e.beforeDrop && e.text.includes('Máy chủ ứng dụng (app)')).map((e) => e.order);
    const afterDropOrdersSpace = sPlaceSpace.orderLog.filter((e) => e.afterDrop).map((e) => e.order);
    const lastBeforeSpace = beforeDropOrdersSpace[beforeDropOrdersSpace.length - 1];
    const firstAfterSpace = afterDropOrdersSpace[0];
    await page.keyboard.press('Control+z');
    const sUndoSpace = await page.evaluate(() => window.__studioState());

    // Cycle 2: Enter source -> Enter candidate place -> Ctrl+z undo -> re-open -> ArrowRight -> Escape cancel.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    const sPlaceEnter = await page.evaluate(() => window.__studioState());
    await page.keyboard.press('Control+z');
    const sUndoEnter = await page.evaluate(() => window.__studioState());

    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');
    const sBeforeCancel = await page.evaluate(() => window.__studioState());
    await page.evaluate(() => { window.__studioSourceFocusCount = 0; });
    await page.keyboard.press('Escape');
    const sCancel = await page.evaluate(() => window.__studioState());
    const cancelSourceFocusCount = await page.evaluate(() => window.__studioSourceFocusCount);
    const inputCounts = await page.evaluate(() => window.__inputCounts);
    const sourceAria = await page.evaluate(() => [...document.querySelectorAll('.studio-node')].map((b) => {
        const ids = (b.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        return { nodeId: b.getAttribute('data-node-id'), describedIds: ids, instructionText: document.getElementById('studio-instructions').textContent.trim(), resolves: ids.every((id) => Boolean(document.getElementById(id))) };
    }));
    await page.close();

    const checks = {
        gShortcutEntersStudio: afterG.insideStudio && afterG.activeNodeId === 'ingress',
        enterSourceStartsPickingWithInstructionAndBeforeDrop: sPicking.phase === 'picking' && sPicking.edgeCount === 0 &&
            sPicking.liveText.includes('Máy chủ ứng dụng (app)') && sPicking.liveText.includes('Mô tả trước khi đặt') &&
            sPicking.orderLog.some((e) => e.kind === 'instruction' && e.beforeDrop),
        arrowRightMovesCandidateAndAnnouncesBeforeDrop: sArrowDb.activeCandId === 'db' && sArrowDb.edgeCount === 0 && sArrowDb.liveText.includes('Cơ sở dữ liệu (db)') && sArrowDb.liveText.includes('Mô tả trước khi đặt'),
        arrowLeftMovesBackAndAnnouncesBeforeDrop: sArrowApp.activeCandId === 'app' && sArrowApp.edgeCount === 0 && sArrowApp.liveText.includes('Máy chủ ứng dụng (app)'),
        spacePlacesEdgeAndAnnouncesAfterDrop: sPlaceSpace.edgeCount === 1 && sPlaceSpace.edges[0]?.from === 'ingress' && sPlaceSpace.edges[0]?.to === 'app' &&
            sPlaceSpace.phase === 'idle' && sPlaceSpace.activeNodeId === 'ingress' && sPlaceSpace.liveText.includes('Kết quả sau khi đặt') &&
            Number.isInteger(lastBeforeSpace) && Number.isInteger(firstAfterSpace) && lastBeforeSpace < firstAfterSpace,
        ctrlZUndoesSpacePlacement: sUndoSpace.edgeCount === 0,
        enterPlacesEdgeAndAnnouncesAfterDrop: sPlaceEnter.edgeCount === 1 && sPlaceEnter.edges[0]?.to === 'app' && sPlaceEnter.liveText.includes('Kết quả sau khi đặt') && sPlaceEnter.activeNodeId === 'ingress',
        ctrlZUndoesEnterPlacement: sUndoEnter.edgeCount === 0,
        escapeCancelsCleanlyWithFocusReturnOnce: sBeforeCancel.phase === 'picking' && sBeforeCancel.activeCandId === 'db' &&
            sCancel.phase === 'idle' && sCancel.edgeCount === 0 && sCancel.activeNodeId === 'ingress' && sCancel.liveText.includes('Đã hủy đặt cạnh') &&
            cancelSourceFocusCount === 1,
        sourceAriaDescribedByResolvesInstructions: sourceAria.every((s) => s.resolves && s.instructionText.length > 0),
        zeroPointerDragOrMouseClick: inputCounts.mouseClicks === 0 && inputCounts.pointerDown === 0 && inputCounts.mouseDown === 0 && inputCounts.dragStart === 0 && inputCounts.drop === 0,
    };
    return {
        ok: Object.values(checks).every(Boolean),
        checks,
        cancelSourceFocusCount,
        gShortcutResult: { insideStudio: afterG.insideStudio, activeNodeId: afterG.activeNodeId },
        beforeDropDescription: { order: lastBeforeSpace, edgeCountAtAnnouncement: 0, text: sArrowApp.liveText },
        afterDropResult: { order: firstAfterSpace, edgeCountAtAnnouncement: 1, text: sPlaceSpace.orderLog.find((e) => e.order === firstAfterSpace)?.text || '' },
        cancelSummary: { edgeCountBefore: sBeforeCancel.edgeCount, edgeCountAfter: sCancel.edgeCount, activeNodeIdAfter: sCancel.activeNodeId, liveText: sCancel.liveText },
        inputCounts,
        orderLog: sPlaceSpace.orderLog.map((e) => ({ order: e.order, kind: e.kind, beforeDrop: e.beforeDrop, afterDrop: e.afterDrop })),
        sourceAria,
        graphDocumentModule: 'apps/web/src/domain/sysdesign/graph-document.mjs (clean HEAD): createGraphDocument + addEdge + undo',
    };
}

async function measureTableAndPolling(context, allPageErrors) {
    const page = await openHarnessPage(context, allPageErrors);
    const toCell = await tabUntil(page, '(el) => el.id === "row-r1"');
    const moves = [];
    const recordCell = async (key) => {
        const s = await page.evaluate(() => window.__tableState());
        moves.push({ key, rowIndex: s.rowIndex, colIndex: s.colIndex, activeId: s.activeId, tabindexZeroCount: s.tabindexZeroCount, colIndexAttr: s.colIndexAttr, declaredHeaders: s.declaredHeaders, expectedHeaders: s.expectedHeaders, headersResolve: s.headersResolve, headerMetadataText: s.headerMetadataText });
    };
    await recordCell('initial-tab');
    for (const k of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home']) {
        await page.keyboard.press(k);
        await recordCell(k);
    }
    const expectedCoords = [[0, 0], [0, 1], [0, 2], [1, 2], [1, 1], [0, 1], [0, 0]];
    const coordsMatch = moves.every((m, i) => m.rowIndex === expectedCoords[i][0] && m.colIndex === expectedCoords[i][1] && m.tabindexZeroCount === 1);
    const tdChecks = moves.slice(1, 5).every((m) => m.headersResolve && JSON.stringify(m.declaredHeaders) === JSON.stringify(m.expectedHeaders) && Number(m.colIndexAttr) === m.colIndex + 1);
    const metaOk = moves[1].headerMetadataText.includes('Tổng hai số') && moves[1].headerMetadataText.includes('Điểm') &&
        moves[2].headerMetadataText.includes('Kết quả') && moves[3].headerMetadataText.includes('Đường đi');
    const allThScopeCol = await page.evaluate(() => window.__tableState().allThScopeCol);
    const tableResult = {
        ok: toCell.found && coordsMatch && tdChecks && metaOk && allThScopeCol,
        tabEnteredGrid: toCell.found,
        arrowCoordinatesMatched: coordsMatch,
        headersAttributesResolve: tdChecks,
        rowAndColMetadataPresent: metaOk,
        allColHeadersScopeCol: allThScopeCol,
        moves,
        screenReaderSpeech: 'NOT_RUN_SCREEN_READER',
    };

    const samples = [
        { status: 'queued', progress: 0, text: 'Đang xếp hàng...' },
        { status: 'queued', progress: 5, text: 'Đang xếp hàng...' },
        { status: 'running', progress: 10, text: 'Đang chấm...' },
        { status: 'running', progress: 25, text: 'Đang chấm...' },
        { status: 'running', progress: 40, text: 'Đang chấm...' },
        { status: 'running', progress: 55, text: 'Đang chấm...' },
        { status: 'running', progress: 70, text: 'Đang chấm...' },
        { status: 'running', progress: 85, text: 'Đang chấm...' },
        { status: 'running', progress: 99, text: 'Đang chấm...' },
        { status: 'finished', verdict: 'AC', progress: 100, announcementText: 'Kết quả chấm: AC — Đạt.' },
    ];
    const results = [];
    for (const s of samples) {
        results.push(await page.evaluate((sample) => window.__runPollSample(sample), s));
        await page.waitForTimeout(15);
    }
    await page.waitForTimeout(50);
    const after = await page.evaluate(() => window.__pollMetricsRead());
    await page.close();
    const announcedFlags = results.map((r) => r.announce);
    const noOpCount = announcedFlags.filter((x) => !x).length;
    const announcedCount = announcedFlags.filter(Boolean).length;
    const pollResult = {
        ok: samples.length === 10 && noOpCount === 7 && announcedCount === 3 &&
            after.metrics.batches === 3 && after.metrics.records === 3 && after.metrics.texts.length === 3 &&
            after.progressValue === 100 && after.liveAriaLive === 'polite' && after.liveRole === 'status',
        pollsTotal: samples.length,
        noOpPolls: noOpCount,
        announcedTransitions: announcedCount,
        expectedMeaningfulTransitions: 3,
        mutationObserverBatches: after.metrics.batches,
        mutationObserverRecords: after.metrics.records,
        mutationObservedTexts: after.metrics.texts,
        visualProgressReached: after.progressValue,
        liveRegionRole: after.liveRole,
        liveRegionAriaLive: after.liveAriaLive,
        sampleAnnounceFlags: announcedFlags,
        scopeNote: 'Chỉ đo thay đổi DOM trên live region (aria-live=polite, role=status) qua MutationObserver; giọng đọc NVDA/JAWS/VoiceOver/TalkBack NOT_RUN_SCREEN_READER.',
    };
    return { table: tableResult, polling: pollResult, pollSamples: samples };
}

async function measureReducedMotion(browser, rootDir, model, normalControl) {
    void model;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const allPageErrors = [];
    await attachVirtualRoutes(context, rootDir);
    const page = await openHarnessPage(context, allPageErrors);
    const m = await page.evaluate(() => window.__motionMetrics());
    await page.close();
    await context.close();
    const animSec = durationSeconds(m.animationDuration);
    const transSec = durationSeconds(m.transitionDuration);
    return {
        ok: m.reduceMatches === true && animSec <= 0.01 && transSec <= 0.01 && normalControl.animationDurationSec > 1 && normalControl.transitionDurationSec > 0.1 && allPageErrors.length === 0,
        emulatedReducedMotion: 'reduce',
        mediaQueryMatches: m.reduceMatches,
        animationDurationSec: animSec,
        transitionDurationSec: transSec,
        rawAnimationDuration: m.animationDuration,
        rawTransitionDuration: m.transitionDuration,
        normalControl,
        contextBoundary: 'Trình duyệt Chromium thật với reducedMotion: reduce; chứng minh CSS @media (prefers-reduced-motion: reduce) tắt chuyển động không thiết yếu.',
    };
}

async function measureZoom200Reflow(browser, rootDir) {
    // WCAG 1.4.10: 1280 CSS px viewport at 200% zoom = 640 CSS px effective width (with deviceScaleFactor 2).
    const context = await browser.newContext({ viewport: { width: 640, height: 900 }, deviceScaleFactor: 2 });
    const allPageErrors = [];
    await attachVirtualRoutes(context, rootDir);
    const page = await openHarnessPage(context, allPageErrors);
    const initialMetrics = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        devicePixelRatio: window.devicePixelRatio,
    }));
    const focusTrail = [];
    for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press('Tab');
        const box = await page.evaluate(() => {
            const a = document.activeElement;
            const r = a?.getBoundingClientRect?.() || { width: 0, height: 0 };
            return {
                id: a?.id || null,
                tag: a?.tagName || null,
                width: Math.round(r.width),
                height: Math.round(r.height),
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
            };
        });
        focusTrail.push(box);
    }
    const finalMetrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
    }));
    await page.close();
    await context.close();
    const noPageHorizontalOverflow = initialMetrics.scrollWidth <= initialMetrics.clientWidth && finalMetrics.scrollWidth <= finalMetrics.clientWidth;
    const targetsNonZeroBoxes = focusTrail.every((f) => f.tag !== 'BODY' && f.width > 0 && f.height > 0);
    return {
        ok: noPageHorizontalOverflow && targetsNonZeroBoxes && allPageErrors.length === 0,
        method: 'WCAG 1.4.10 reflow equivalent: viewport 640 CSS px (200% của 1280 px) + deviceScaleFactor=2',
        viewportCssPxWidth: 640,
        deviceScaleFactor: initialMetrics.devicePixelRatio,
        initialMetrics,
        finalMetrics,
        noPageHorizontalOverflow,
        twelveTabFocusTargetsNonZeroBoxes: targetsNonZeroBoxes,
        focusTrailCount: focusTrail.length,
    };
}

async function measureCleanWorkbenchKeyboard(context, allPageErrors) {
    const page = await context.newPage();
    page.on('pageerror', (err) => allPageErrors.push(String(err.message || err)));
    await page.goto(`${VIRTUAL_ORIGIN}/workbench-probe.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__wbReady === true, null, { timeout: 15000 });

    const activeNodeId = () => page.evaluate(() => document.activeElement?.getAttribute?.('data-node-id') || null);
    async function tabUntilNode(nodeId, maxTabs = 260) {
        let transientBodyCount = 0;
        for (let i = 0; i < maxTabs; i += 1) {
            if ((await activeNodeId()) === nodeId) return { found: true, tabs: i, transientBodyCount };
            await page.keyboard.press('Tab');
            if ((await page.evaluate(() => document.activeElement?.tagName)) === 'BODY') transientBodyCount += 1;
        }
        return { found: false, tabs: maxTabs, transientBodyCount };
    }

    const edgesBefore = await page.evaluate(() => JSON.parse(window.__wb.getValue()).edges.length);
    const t1 = await tabUntilNode('ingress');
    await page.keyboard.press('w');
    const wirePressed = await page.evaluate(() => document.querySelector('[data-tool="wire"]')?.getAttribute('aria-pressed') || null);
    const t2 = await tabUntilNode('ingress');
    await page.keyboard.press('Enter');
    const sourceBanner = await page.evaluate(() => document.querySelector('.cn-sd-wiring-hint')?.textContent?.trim() || '');
    const targetId = 'app';
    const t3 = await tabUntilNode(targetId);
    await page.keyboard.press('Enter');
    const edgesAfterEnter = await page.evaluate(() => JSON.parse(window.__wb.getValue()).edges.length);
    await page.keyboard.press('Control+z');
    const edgesAfterUndo = await page.evaluate(() => JSON.parse(window.__wb.getValue()).edges.length);
    await page.keyboard.press('Escape');
    const pointerDragEvents = await page.evaluate(() => window.__pointerDragEvents);
    await page.close();

    return {
        ok: t1.found && t2.found && t3.found && wirePressed === 'true' && edgesAfterEnter === edgesBefore + 1 && edgesAfterUndo === edgesBefore && pointerDragEvents === 0,
        component: 'createSysDesignWorkbench (apps/web/src/components/system-design/workbench.mjs — clean HEAD)',
        wirePressedAfterKeyW: wirePressed,
        sourceBannerText: sourceBanner,
        edgesBefore,
        edgesAfterEnterOnTarget: edgesAfterEnter,
        edgesAfterControlZ: edgesAfterUndo,
        tabCounts: { firstToSource: t1.tabs, backToSource: t2.tabs, toTarget: t3.tabs },
        pointerOrDragEventCount: pointerDragEvents,
        transientBodyFocusStepsDuringCanvasRenderTabbing: t1.transientBodyCount + t2.transientBodyCount + t3.transientBodyCount,
        note: 'Workbench clean HEAD renderCanvas() thay thẻ nút khi render lại nên activeElement có thể rơi tạm vào BODY giữa chuỗi Tab (ghi nhận trung thực ở trên); Tab thuần vẫn tới nguồn và đích tạo cạnh + Ctrl+Z hoàn tác với 0 pointer/drag event.',
    };
}

async function measureForBrowser(chromium, executablePath, rootDir) {
    const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    try {
        let browserProduct = 'Chromium';
        try {
            const cdp = await browser.newBrowserCDPSession();
            const info = await cdp.send('Browser.getVersion');
            browserProduct = info.product || browserProduct;
            await cdp.detach();
        } catch {}
        const model = await import(pathToFileURL(join(rootDir, ...MODEL_REL.split('/'))).href);
        const allPageErrors = [];
        const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
        await attachVirtualRoutes(context, rootDir);

        const p1 = await measureFocusHeadingsIconsErrorNonColor(context, allPageErrors, model);
        const positiveTabindex = await measurePositiveTabindex(context, allPageErrors, model);
        const tm = await measureTabsAndModal(context, allPageErrors);
        const learner = await measureLearnerLoop(context, allPageErrors, model);
        const studio = await measureStudioNonDrag(context, allPageErrors);
        const tp = await measureTableAndPolling(context, allPageErrors);
        const workbench = await measureCleanWorkbenchKeyboard(context, allPageErrors);
        const reducedMotion = await measureReducedMotion(browser, rootDir, model, p1.normalMotionControl);
        const zoom200Reflow = await measureZoom200Reflow(browser, rootDir);
        await context.close();

        const checks = {
            focusSkip: p1.focusSkip,
            positiveTabindexProbe: positiveTabindex,
            headings: p1.headings,
            icons: p1.icons,
            errorAnnouncement: p1.errorAnnouncement,
            nonColor: p1.nonColor,
            tabs: tm.tabs,
            modal: tm.modal,
            keyboardLearnerLoop: learner,
            nonDragStudio: studio,
            tableNavigation: tp.table,
            pollingLiveRegion: tp.polling,
            reducedMotion,
            zoom200Reflow,
            cleanWorkbenchKeyboardNonDrag: workbench,
        };
        const groupResults = {};
        for (const [k, v] of Object.entries(checks)) groupResults[k] = v.ok ? 'PASS' : 'FAIL';
        const allGroupsPassed = Object.values(groupResults).every((v) => v === 'PASS') && allPageErrors.length === 0;
        return {
            browserProduct,
            browserVersion: browser.version(),
            checks,
            groupResults,
            allGroupsPassed,
            pageErrors: allPageErrors,
        };
    } finally {
        await browser.close();
    }
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.rootDir || ROOT);
    const model = await import(pathToFileURL(join(rootDir, ...MODEL_REL.split('/'))).href);
    const { chromium } = await resolvePlaywright();
    const paths = candidateBrowserPaths();
    const chromePath = findExisting(paths.chrome);
    if (!chromePath && !options.chromiumExecutablePath) throw new Error('System Chrome/Chromium executable not found (never auto-downloaded).');
    const edgePath = findExisting(paths.edge);
    const firefoxPath = findExisting(paths.firefox);

    const primary = await measureForBrowser(chromium, options.chromiumExecutablePath || chromePath, rootDir);
    const measuredBrowsers = [
        {
            browserLabel: 'Google Chrome (Chromium)',
            browserProduct: primary.browserProduct,
            browserVersion: primary.browserVersion,
            kind: 'AUTOMATED_KEYBOARD_SCRIPT',
            screenReaderAttached: false,
            groupResults: primary.groupResults,
            pageErrorCount: primary.pageErrors.length,
            result: primary.allGroupsPassed ? 'PASS' : 'FAIL',
        },
    ];
    const browserComparison = { secondaryRun: 'NOT_RUN_EDGE_ABSENT' };
    if (edgePath && options.runSecondaryBrowser !== false) {
        const secondary = await measureForBrowser(chromium, edgePath, rootDir);
        measuredBrowsers.push({
            browserLabel: 'Microsoft Edge (Chromium)',
            browserProduct: secondary.browserProduct,
            browserVersion: secondary.browserVersion,
            kind: 'AUTOMATED_KEYBOARD_SCRIPT',
            screenReaderAttached: false,
            groupResults: secondary.groupResults,
            pageErrorCount: secondary.pageErrors.length,
            result: secondary.allGroupsPassed ? 'PASS' : 'FAIL',
        });
        browserComparison.secondaryRun = secondary.allGroupsPassed ? 'PASS' : 'FAIL';
        browserComparison.groupResultsMatchPrimary = JSON.stringify(secondary.groupResults) === JSON.stringify(primary.groupResults);
    }

    const passedGroups = Object.values(primary.groupResults).filter((r) => r === 'PASS').length;
    const totalGroups = Object.keys(primary.groupResults).length;
    const core = {
        schemaVersion: 1,
        phase: 29,
        scope: {
            kind: 'FOCUSED_DOM_HARNESS_PLUS_PURE_MODEL_AND_CLEAN_HEAD_MODULES',
            modelPath: MODEL_REL,
            cleanHeadModulesUsed: [
                'tests/spec-models/domain/accessibility/focus-keymap-model.mjs',
                'apps/web/src/core/ui/overlay.mjs',
                'apps/web/src/domain/sysdesign/graph-document.mjs',
                'apps/web/src/components/system-design/workbench.mjs',
            ],
            productionWorkspaceViewWiringModified: false,
            productionWorkspaceViewWiringTested: false,
            dirtyWorkingTreeModulesImported: false,
            virtualOrigin: VIRTUAL_ORIGIN,
            hostSocketsListened: 0,
        },
        scopeLabels: {
            index0_focus_headings_skiplink_icons_errors_nondrag: 'PASS_FOCUSED_HARNESS_AND_PURE_MODEL_REAL_CHROMIUM',
            index1_screenReader: 'NOT_RUN_SCREEN_READER',
            index1_keyboard_zoom_reducedMotion_table_polling: 'PASS_REAL_CHROMIUM_AUTOMATED_KEYBOARD_AND_MUTATION_OBSERVER',
            index2_keyboardLearnerLoop: 'PASS_FOCUSED_HARNESS_REAL_CHROMIUM_NO_MOUSE_NO_POINTER',
            index3_keymap_editorExit_beforeDrop_afterDrop: 'PASS_KEYMAP_MODEL_AND_REAL_CHROMIUM_HARNESS',
            index4_browserScreenReaderMatrix: 'OPEN_AUTOMATED_CHROMIUM_MEASURED_SCREEN_READERS_NOT_RUN',
        },
        keymap: {
            tabActivationMode: model.TAB_ACTIVATION_MODE,
            surfaces: [...model.KEYMAP_SURFACES],
            table: model.KEYMAP_TABLE.map((r) => ({ ...r })),
            measuredSurfacesInChromium: {
                tab: primary.checks.tabs.ok,
                modal: primary.checks.modal.ok,
                editor: primary.checks.keyboardLearnerLoop.keymapEditorContrast,
                studio: primary.checks.nonDragStudio.checks.spacePlacesEdgeAndAnnouncesAfterDrop &&
                    primary.checks.nonDragStudio.checks.arrowRightMovesCandidateAndAnnouncesBeforeDrop &&
                    primary.checks.nonDragStudio.checks.escapeCancelsCleanlyWithFocusReturnOnce,
            },
        },
        checks: primary.checks,
        browserMatrix: {
            measuredBrowsers,
            secondaryBrowserComparison: browserComparison,
            unmeasuredBrowsers: [
                { browser: 'Firefox', status: firefoxPath ? 'NOT_RUN_FIREFOX_PRESENT_NOT_EXECUTED' : 'NOT_RUN_BROWSER_NOT_INSTALLED' },
                { browser: 'WebKit / Safari', status: 'NOT_RUN_BROWSER_NOT_INSTALLED' },
            ],
            screenReaders: {
                NVDA: 'NOT_RUN_SCREEN_READER',
                JAWS: 'NOT_RUN_SCREEN_READER',
                VoiceOver: 'NOT_RUN_SCREEN_READER',
                TalkBack: 'NOT_RUN_SCREEN_READER',
            },
            physicalMobileDevice: 'NOT_RUN_PHYSICAL_DEVICE',
            automatedVsRealUserNote: 'Tất cả lượt đo đều là script bàn phím tự động (Playwright page.keyboard + DOM/MutationObserver/computed style) trên harness tập trung và module clean HEAD; khong phai thao tac cua nguoi dung that và KHÔNG có giọng đọc trình đọc màn hình thật.',
        },
        summary: {
            totalCheckGroups: totalGroups,
            passedCheckGroups: passedGroups,
            allGroupsPassed: primary.allGroupsPassed,
            pageErrors: primary.pageErrors,
        },
    };
    return finalizeEvidence(core).object;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const outPath = join(ROOT, ...EVIDENCE_REL.split('/'));
    const evidence = await runAudit({ rootDir: ROOT });
    writeFileSync(outPath, serializeCanonical(evidence), 'utf8');
    console.log(`Wrote ${EVIDENCE_REL}: allGroupsPassed=${evidence.summary.allGroupsPassed} groups=${evidence.summary.passedCheckGroups}/${evidence.summary.totalCheckGroups} sha256=${evidence.payloadSha256}`);
    if (!evidence.summary.allGroupsPassed) process.exitCode = 1;
}


// __NEXT_PART__



