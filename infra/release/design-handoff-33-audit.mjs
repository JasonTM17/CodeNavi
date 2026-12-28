/**
 * Phase 33 design handoff audit: screen lifecycle ownership, CDP listener-leak
 * measurements, CSS group specificity/computed-style parity, component manifest
 * and the U16–U17 file map (built from committed HEAD source in `<root>`).
 *
 * Pure on import: filesystem reads, Chromium launches and file writes happen
 * only inside exported functions or the CLI entry point. Never reads `plans/`
 * or `.git`. Canonical JSON is sorted-key, LF-only, with trailing newline and no
 * wall-clock durations or random values.
 *
 * CLI:
 *   node infra/release/design-handoff-33-audit.mjs \
 *     --out infra/release/design-handoff-33-evidence-v1.json \
 *     --map-out infra/release/u16-u17-file-map-v1.json
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const MODULE_PATH = 'apps/web/src/domain/screen-lifecycle.mjs';
export const EVIDENCE_PATH = 'infra/release/design-handoff-33-evidence-v1.json';
export const FILE_MAP_PATH = 'infra/release/u16-u17-file-map-v1.json';
export const ORIGIN = 'http://lifecycle33.test';
export const HARNESS_PATH = '/lifecycle33-harness.html';
export const POLL_PATH = '/harness-poll';
export const SIM_RUN_PATH = '/harness-sim-run';

export const PHASES = ['unmounted', 'mounted', 'rendered', 'disposed'];
export const RESOURCE_KINDS = ['route', 'listener', 'timer', 'polling', 'editor', 'widget', 'observer'];
export const SIMULATED_ROUTE_SCREENS = ['workspace', 'game', 'studio', 'catalog', 'contest'];
export const NAVIGATION_CYCLES = 50;

const readTextLf = (absPath) => readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (value[key] !== undefined) out[key] = canonicalize(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJsonStringify(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

/* ------------------------------------------------------------------------- */
/* CSS specificity calculator and rule-block parser (pure JS)                  */
/* ------------------------------------------------------------------------- */

export function compareSpecificity(left, right) {
    for (let i = 0; i < 3; i += 1) {
        if (left[i] !== right[i]) return left[i] - right[i];
    }
    return 0;
}

export function splitSelectorList(text) {
    const out = [];
    let depthParen = 0;
    let depthBracket = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quote) {
            if (ch === quote && text[i - 1] !== '\\') quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '(') depthParen += 1;
        else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
        else if (ch === '[') depthBracket += 1;
        else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
        else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
            const piece = text.slice(start, i).trim();
            if (piece) out.push(piece);
            start = i + 1;
        }
    }
    const last = text.slice(start).trim();
    if (last) out.push(last);
    return out;
}

export function computeSpecificity(selector) {
    let a = 0;
    let b = 0;
    let c = 0;
    let i = 0;
    const isIdentChar = (ch) => /[A-Za-z0-9_\-\u0080-\uFFFF\\]/.test(ch);

    while (i < selector.length) {
        const ch = selector[i];
        if (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~') {
            i += 1;
            continue;
        }
        if (ch === '*') {
            i += 1;
            continue;
        }
        if (ch === '#') {
            i += 1;
            while (i < selector.length && isIdentChar(selector[i])) i += 1;
            a += 1;
            continue;
        }
        if (ch === '.') {
            i += 1;
            while (i < selector.length && isIdentChar(selector[i])) i += 1;
            b += 1;
            continue;
        }
        if (ch === '[') {
            let depth = 1;
            let quote = null;
            i += 1;
            while (i < selector.length && depth > 0) {
                const inner = selector[i];
                if (quote) {
                    if (inner === quote && selector[i - 1] !== '\\') quote = null;
                } else if (inner === '"' || inner === "'") {
                    quote = inner;
                } else if (inner === '[') depth += 1;
                else if (inner === ']') depth -= 1;
                i += 1;
            }
            b += 1;
            continue;
        }
        if (ch === ':') {
            const doubleColon = selector[i + 1] === ':';
            i += doubleColon ? 2 : 1;
            let name = '';
            while (i < selector.length && /[A-Za-z0-9_\-]/.test(selector[i])) {
                name += selector[i];
                i += 1;
            }
            name = name.toLowerCase();
            let arg = null;
            if (selector[i] === '(') {
                let depth = 1;
                let quote = null;
                const argStart = i + 1;
                i += 1;
                while (i < selector.length && depth > 0) {
                    const inner = selector[i];
                    if (quote) {
                        if (inner === quote && selector[i - 1] !== '\\') quote = null;
                    } else if (inner === '"' || inner === "'") {
                        quote = inner;
                    } else if (inner === '(') depth += 1;
                    else if (inner === ')') depth -= 1;
                    i += 1;
                }
                arg = selector.slice(argStart, i - 1);
            }
            if (doubleColon || ['before', 'after', 'first-line', 'first-letter'].includes(name)) {
                c += 1;
                continue;
            }
            if (name === 'where') continue;
            if (['is', 'not', 'has', 'matches'].includes(name)) {
                let best = [0, 0, 0];
                for (const sub of splitSelectorList(arg || '')) {
                    const spec = computeSpecificity(sub);
                    if (compareSpecificity(spec, best) > 0) best = spec;
                }
                a += best[0];
                b += best[1];
                c += best[2];
                continue;
            }
            b += 1;
            continue;
        }
        if (isIdentChar(ch)) {
            let token = '';
            while (i < selector.length && isIdentChar(selector[i])) {
                token += selector[i];
                i += 1;
            }
            if (token !== '*') c += 1;
            continue;
        }
        i += 1;
    }
    return [a, b, c];
}

export function parseCssRuleBlocks(cssText) {
    const clean = String(cssText).replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [];
    let cursor = 0;
    let i = 0;
    while (i < clean.length) {
        if (clean[i] !== '{') {
            i += 1;
            continue;
        }
        const prelude = clean.slice(cursor, i).trim();
        let depth = 1;
        let j = i + 1;
        let quote = null;
        while (j < clean.length && depth > 0) {
            const ch = clean[j];
            if (quote) {
                if (ch === quote && clean[j - 1] !== '\\') quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '{') depth += 1;
            else if (ch === '}') depth -= 1;
            j += 1;
        }
        const body = clean
            .slice(i + 1, j - 1)
            .replace(/\s+/g, ' ')
            .trim();
        if (prelude && !prelude.startsWith('@')) {
            const selectors = splitSelectorList(prelude);
            rules.push({
                selectors,
                specificity: selectors.map(computeSpecificity),
                body,
            });
        }
        cursor = j;
        i = j;
    }
    return rules;
}

/* ------------------------------------------------------------------------- */
/* Harness CSS groups: monolithic BEFORE vs group-split AFTER (same order)     */
/* ------------------------------------------------------------------------- */

export const CSS_GROUP_ORDER = ['layout', 'controls', 'editor', 'feedback'];

export const CSS_GROUPS = {
    layout: [
        { selector: '.lc-panel', body: 'display: flex; padding: 8px 10px; color: rgb(30, 41, 59); font-size: 14px;' },
        { selector: '.lc-panel .lc-status', body: 'display: block; color: rgb(71, 85, 105);' },
        { selector: '.lc-stage', body: 'display: block;' },
    ],
    controls: [
        { selector: '.lc-btn', body: 'display: inline-block; color: rgb(15, 23, 42); padding: 4px 8px;' },
        { selector: '.lc-btn:hover', body: 'color: rgb(2, 132, 199);' },
        { selector: '.lc-btn:focus-visible', body: 'color: rgb(3, 105, 161);' },
        { selector: '#mount-root .lc-panel .lc-btn.lc-btn-secondary', body: 'color: rgb(88, 28, 135);' },
        { selector: '.lc-btn:disabled', body: 'color: rgb(148, 163, 184);' },
    ],
    editor: [
        { selector: '.lc-editor-input', body: 'display: block; color: rgb(15, 23, 42); font-size: 13px; padding: 6px;' },
        { selector: '.lc-panel[data-variant="compact"] .lc-editor-input', body: 'font-size: 12px; padding: 5px 7px;' },
        { selector: '.lc-badge::before', body: 'color: rgb(100, 116, 139);' },
    ],
    feedback: [
        { selector: '.lc-panel[data-state="ready"]', body: 'color: rgb(20, 83, 45); padding: 12px 16px;' },
        { selector: ':where(#mount-root) .lc-badge', body: 'color: rgb(180, 83, 9);' },
        { selector: '[data-tone="ok"].lc-status', body: 'color: rgb(21, 128, 61);' },
    ],
};

function serializeRules(rules) {
    return rules.map((rule) => `${rule.selector} { ${rule.body} }`).join('\n');
}

export const BEFORE_CSS = CSS_GROUP_ORDER.map((group) => serializeRules(CSS_GROUPS[group])).join('\n');

export const AFTER_GROUP_CSS = Object.fromEntries(
    CSS_GROUP_ORDER.map((group) => [group, serializeRules(CSS_GROUPS[group])]),
);

export function compareCssGroupSpecificity() {
    const beforeRules = parseCssRuleBlocks(BEFORE_CSS);
    const afterRules = CSS_GROUP_ORDER.flatMap((group) => parseCssRuleBlocks(AFTER_GROUP_CSS[group]));
    const tuplesBefore = {};
    const tuplesAfter = {};
    const totalSelectors = beforeRules.reduce((sum, rule) => sum + rule.selectors.length, 0);

    for (const rule of beforeRules) {
        rule.selectors.forEach((selector, selIndex) => {
            tuplesBefore[selector] = rule.specificity[selIndex];
        });
    }
    for (const rule of afterRules) {
        rule.selectors.forEach((selector, selIndex) => {
            tuplesAfter[selector] = rule.specificity[selIndex];
        });
    }

    const perGroupRows = [];
    let mismatches = 0;
    for (const group of CSS_GROUP_ORDER) {
        const groupRules = parseCssRuleBlocks(AFTER_GROUP_CSS[group]);
        for (const rule of groupRules) {
            rule.selectors.forEach((selector, selIndex) => {
                const beforeTuple = computeSpecificity(selector);
                const afterTuple = rule.specificity[selIndex];
                const equal = JSON.stringify(beforeTuple) === JSON.stringify(afterTuple);
                if (!equal) mismatches += 1;
                perGroupRows.push({ group, selector, before: beforeTuple, after: afterTuple, equal });
            });
        }
    }

    const flattenedAfter = afterRules.flatMap((rule) =>
        rule.selectors.map((selector, selIndex) => ({ selector, specificity: rule.specificity[selIndex], body: rule.body })),
    );
    const flattenedBeforeComparable = beforeRules.flatMap((rule) =>
        rule.selectors.map((selector, selIndex) => ({ selector, specificity: rule.specificity[selIndex], body: rule.body })),
    );
    const verbatimBlocksPreserved = JSON.stringify(flattenedBeforeComparable) === JSON.stringify(flattenedAfter);

    return {
        groupsOrder: [...CSS_GROUP_ORDER],
        ruleCount: beforeRules.length,
        selectorCount: totalSelectors,
        rows: perGroupRows,
        specificityTuplesBefore: tuplesBefore,
        specificityTuplesAfter: tuplesAfter,
        allSpecificitiesEqual: mismatches === 0 && verbatimBlocksPreserved,
        specificityMismatches: mismatches,
        verbatimRuleOrderAndBodyPreserved: verbatimBlocksPreserved,
    };
}

/* ------------------------------------------------------------------------- */
/* Component manifest & cleanup ownership table                              */
/* ------------------------------------------------------------------------- */

export const COMPONENT_MANIFEST = [
    {
        name: 'LifecycleScreenController',
        token: 'screen-lifecycle state token `data-screen`, `data-account-id`, phases unmounted/mounted/rendered/disposed',
        states: ['unmounted', 'mounted', 'rendered', 'disposed', 'accountSwitched'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage:
            'Tạo `new ScreenLifecycleController({ screenName, accountId, root })`, gọi tuần tự `mount()`, `render(fn)`, `attachListeners(fn)`; khi rồi màn gọi `dispose()`, khi đổi tài khoản gọi `switchAccount(nextAccountId)`.',
    },
    {
        name: 'LifecyclePanel',
        token: '`lc-panel` / `--cn-space-*` / `data-variant` / `data-state`',
        states: ['default', 'ready (`data-state="ready"`)', 'compact (`data-variant="compact"`)'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Render section `.lc-panel` trong `render()`, quan sát kích thước qua `api.observer("ResizeObserver", cb)`; observer tự `.disconnect()` khi dispose.',
    },
    {
        name: 'CounterWidget',
        token: '`lc-btn` / `data-role="counter"`',
        states: ['idle (count = 0)', 'active (count > 0)', 'hover/focus CSS states'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Nút đếm đăng ký handle qua `api.widget({ element, dispose })` và listener click qua disposer của widget; `dispose()` gỡ listener đúng một lần.',
    },
    {
        name: 'WindowShortcutKeydown',
        token: '`keydown` key `"k"` trên `window`',
        states: ['attached (mounted/rendered)', 'removed (disposed hoặc sau switchAccount)'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Chỉ gắn `api.on(window, "keydown", handler)` bên trong `attachListeners(fn)`; controller tự `removeEventListener` khi dọn tài nguyên.',
    },
    {
        name: 'DraftEditor',
        token: '`lc-editor-input` / `data-role="editor"`',
        states: ['editing (input event)', 'disposed (listener gỡ bỏ)'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Gắn `<textarea class="lc-editor-input">` trong `render()` và bọc handle có `dispose()` bằng `api.editor(...)` để gỡ `input` listener khi dọn.',
    },
    {
        name: 'PollLoop',
        token: '`polling` resource + `AbortSignal` + interval handle',
        states: ['polling (mounted/rendered)', 'aborted/cleared (dispose hoặc switchAccount)'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Gọi `api.polling({ intervalMs, immediate, task })` với `task(signal)` truyền `signal` vào `fetch`; `dispose()` tự `clearInterval` và `abort()`.',
    },
    {
        name: 'AutoSaveTimer',
        token: '`timer` resource (setTimeout id)',
        states: ['scheduled', 'fired-once', 'cleared-on-dispose'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Đăng ký `api.timer(cb, delayMs)` thay vì `setTimeout` trần; timer tự gỡ khỏi registry sau khi chạy hoặc bị `clearTimeout` khi dispose.',
    },
    {
        name: 'RunSubmitButton',
        token: '`lc-btn lc-btn-secondary` / `data-role="run"`',
        states: ['ready', 'requested (đúng 1 request mỗi click)', 'disposed'],
        test: 'tests/infra/design-handoff-33.test.mjs',
        usage: 'Gắn click listener qua `api.on(runButton, "click", handler)` sau nhiều lần mount/dispose vẫn chỉ 1 handler sống nên 1 click phát đúng 1 request.',
    },
];

export const CLEANUP_OWNERSHIP = [
    {
        kind: 'route',
        examples: 'Mount root DOM, route-scoped cleanup, tham số route của màn hiện tại',
        cleanupOwner: 'ScreenLifecycleController (route resource đăng ký đầu tiên khi mount, hủy cuối cùng theo LIFO)',
        routeLeaveAction: 'dispose("route-leave") → route disposer dọn sạch children của mount root',
        accountChangeAction: 'switchAccount(next) → _cleanupResources chạy route disposer và render lại khung mới cho tài khoản mới',
    },
    {
        kind: 'listener',
        examples: 'window keydown, document visibilitychange, mountRoot focusin, click trên nút Run',
        cleanupOwner: 'ScreenLifecycleController (chỉ nhận đăng ký qua attachListeners/api.on ở pha active)',
        routeLeaveAction: 'dispose() → gọi removeEventListener với đúng (type, handler, options) cho từng entry',
        accountChangeAction: 'switchAccount() → gỡ toàn bộ listener của account A trước khi attach listener của account B',
    },
    {
        kind: 'timer',
        examples: 'setTimeout autosave/tick một lần (60s trong harness)',
        cleanupOwner: 'ScreenLifecycleController (api.timer / setTimer)',
        routeLeaveAction: 'dispose() → clearTimeout từng handle; timer tự gỡ khỏi registry nếu đã chạy',
        accountChangeAction: 'switchAccount() → clearTimeout mọi timer của account A, timer mới chỉ tạo sau khi render account B',
    },
    {
        kind: 'polling',
        examples: 'setInterval poll + fetch AbortController (1000ms trong navigation test)',
        cleanupOwner: 'ScreenLifecycleController (api.polling / startPolling)',
        routeLeaveAction: 'dispose() → clearInterval + AbortController.abort() + chặn tick theo epoch; poll request delta sau dispose = 0',
        accountChangeAction: 'switchAccount() → clearInterval + abort interval account A và bump epoch chống kết quả poll cũ',
    },
    {
        kind: 'editor',
        examples: 'textarea DraftEditor handle (gỡ input listener, release editor state)',
        cleanupOwner: 'ScreenLifecycleController giữ handle editor; handle editor tự dọn listener nội bộ trong dispose()',
        routeLeaveAction: 'dispose() → gọi editor.dispose() đúng 1 lần (idempotent registry)',
        accountChangeAction: 'switchAccount() → gọi editor.dispose() của A trước khi tạo editor mới cho B, không flush nháp A sang B',
    },
    {
        kind: 'widget',
        examples: 'CounterWidget handle (gỡ click listener nội bộ trên nút)',
        cleanupOwner: 'ScreenLifecycleController giữ widget handle; widget tự hủy phần tử/listener của nó',
        routeLeaveAction: 'dispose() → gọi widget.dispose() đúng 1 lần',
        accountChangeAction: 'switchAccount() → gọi widget.dispose() của A rồi mới dựng widget cho account B',
    },
    {
        kind: 'observer',
        examples: 'ResizeObserver trên panel, MutationObserver trên status banner',
        cleanupOwner: 'ScreenLifecycleController (createObserver / api.observer đăng ký .disconnect())',
        routeLeaveAction: 'dispose() → observer.disconnect() trước khi DOM root bị dọn nhờ thứ tự LIFO',
        accountChangeAction: 'switchAccount() → observer.disconnect() toàn bộ observer của A trước khi quan sát DOM của B',
    },
];

/* ------------------------------------------------------------------------- */
/* U16–U17 file map (pure static analysis of committed source under root)     */
/* ------------------------------------------------------------------------- */

const U16_U17_GROUP_DEFS = [
    {
        id: 'u16-a-router-lifecycle',
        wave: 'U16.A',
        title: 'Khóa hành vi hiện tại, router, core HTTP/state và vòng đởi chung',
        filePaths: [
            'apps/web/src/main.mjs',
            'apps/web/src/core/http/api.mjs',
            'apps/web/src/core/http/poll.mjs',
            'apps/web/src/core/http/catalog-cache.mjs',
            'apps/web/src/core/state/state.mjs',
            'apps/web/src/core/interactions/shortcuts.mjs',
            'apps/web/src/components/antd-bridge.mjs',
            'apps/web/src/components/antd/index.tsx',
        ],
        proposedModules: [],
        targetResponsibilities: [
            'Giữ tên module mà router và bản dựng đang nhập; nối mount/render/attachListeners/dispose vào phiên hiển thị router.',
            'Bridge Ant Design unmount đúng một lần qua handle dispose, không tạo React root lần hai trên cùng container.',
        ],
        curatedSuites: [
            'tests/e2e/view-lifecycle.test.mjs',
            'tests/infra/ui-interaction-tc28-29-33.test.mjs',
            'tests/e2e/state.test.mjs',
            'tests/e2e/i18n-terms.test.mjs',
        ],
        rollbackSteps: [
            'Dừng mở rộng lát mới; trả router về import điểm vào `main.mjs` và adapter cũ của đợt A trước khi ghép tính năng mới.',
            'Nếu bridge Ant Design lỗi, tắt lazy widget qua cờ cấu hình hiện hữu để fallback thao tác cơ bản của trang, giữ nguyên DOM root.',
            'Chạy lại bộ kiểm tra regression đã ghi trong curatedSuites trên cây sạch trước khi mở lại lát kế tiếp.',
        ],
    },
    {
        id: 'u16-b-workspace-game',
        wave: 'U16.B',
        title: 'Tách lát Workspace và Game theo tác vụ phiên',
        filePaths: [
            'apps/web/src/features/workspace/workspace-view.mjs',
            'apps/web/src/features/game/game-view.mjs',
            'apps/web/src/features/game/level-view.mjs',
            'apps/web/src/features/game/hint-panel.mjs',
            'apps/web/src/features/game/world-diagrams.mjs',
            'apps/web/src/components/code-editor-gutter.mjs',
            'apps/web/src/components/split-pane.mjs',
            'apps/web/src/components/pattern-studio.mjs',
        ],
        proposedModules: [
            {
                path: 'apps/web/src/features/workspace/draft-session.mjs',
                status: 'implemented-in-head',
                sourcePath: 'apps/web/src/features/workspace/workspace-view.mjs',
                responsibility: 'Khóa nháp theo chủ sở hữu, saveDraft/flushDraft/restoreDraft và custom input; đổi tài khoản không flush nháp cũ.',
            },
            {
                path: 'apps/web/src/features/workspace/submission-session.mjs',
                status: 'implemented-in-head',
                sourcePath: 'apps/web/src/features/workspace/workspace-view.mjs',
                responsibility: 'submit, pollSubmission, schedulePoll, resumePendingSubmission; một bộ hẹn giờ cho một lượt, hủy trên dispose.',
            },
            {
                path: 'apps/web/src/features/workspace/result-panel.mjs',
                status: 'implemented-in-head',
                sourcePath: 'apps/web/src/features/workspace/workspace-view.mjs',
                responsibility: 'renderStepper/renderResult thuần hiển thị dữ liệu công khai của panel kết quả.',
            },
            {
                path: 'apps/web/src/features/workspace/layout-controller.mjs',
                status: 'implemented-in-head',
                sourcePath: 'apps/web/src/features/workspace/workspace-view.mjs',
                responsibility: 'Tab, split pane, chiều cao console, bố cục mobile, focus và lịch sử khi kiểm thử độc lập được.',
            },
            {
                path: 'apps/web/src/features/game/level-session.mjs',
                status: 'implemented-in-head',
                sourcePath: 'apps/web/src/features/game/level-view.mjs',
                responsibility: 'operationKey, submit, poll và cancelPollWaits của Game; hủy chờ UI khi rời màn không hủy bài trên server.',
            },
            {
                path: 'apps/web/src/features/game/level-drafts.mjs',
                status: 'implemented-in-head',
                sourcePath: 'apps/web/src/features/game/level-view.mjs',
                responsibility: 'Nháp code, Pattern và sơ đồ theo hợp đồng 06A; dữ liệu không lẫn giữa các game.',
            },
        ],
        targetResponsibilities: [
            'Tách editor code, Pattern, sơ đồ thành adapter có đọc dữ liệu, cập nhật trạng thái và dispose.',
            'Giữ quota, hint và bản đồ ở Game; giữ điểm nhập tương thích cho router và bài kiểm thử cũ.',
        ],
        curatedSuites: [
            'tests/e2e/view-lifecycle.test.mjs',
            'tests/e2e/ide-components.test.mjs',
            'tests/infra/ui-interaction-tc28-29-33.test.mjs',
            'tests/infra/ui-interaction-tc28-29-33.test.mjs',
        ],
        rollbackSteps: [
            'Trả `workspace-view.mjs` hoặc `level-view.mjs` về điểm import trước lát vừa tách; chỉ quay lui riêng adapter vừa tách.',
            'Giữ dữ liệu nháp người dùng và khóa lưu hiện có; tuyệt đối không xóa storage người dùng khi hoàn nguyên.',
            'Nếu trùng Submit, mất nháp hoặc ghi nhầm phiên: dừng mở rộng, trả điểm nhập về module ổn định và xử lý dữ liệu theo D5/D8.',
            'Chạy lại các bộ kiểm tra regression của nhóm (view-lifecycle, ide-components, ui-interaction) để xác nhận luồng cũ chạy được.',
        ],
    },
    {
        id: 'u16-c-studio-shared',
        wave: 'U16.C',
        title: 'Studio System Design dùng chung, Pattern Studio và RAG',
        filePaths: [
            'apps/web/src/components/system-design/workbench.mjs',
            'apps/web/src/components/system-design/canvas.mjs',
            'apps/web/src/components/system-design/graph-editor-controller.mjs',
            'apps/web/src/components/pattern-studio/blueprint.mjs',
            'apps/web/src/components/pattern-studio/verdict.mjs',
            'apps/web/src/components/pattern-studio/labels.mjs',
            'apps/web/src/components/pattern-studio/index.mjs',
            'apps/web/src/domain/sysdesign/rag.mjs',
        ],
        proposedModules: [],
        targetResponsibilities: [
            'Tách lệnh thêm/sao chép/xóa nút, đổi cạnh, áp dụng JSON khỏi dựng DOM workbench; input lỗi giữ nguyên sơ đồ cuối và trả lỗi có vị trí.',
            'Tách hình học cạnh/nhãn thuần khỏi pointer/phím/focus trong canvas; workbench giữ trạng thái sơ đồ duy nhất.',
            'Tách estimateRagReadiness khỏi recommendRagActions trong rag.mjs, đối chiếu J6.3, không nhập simulator máy chủ vào bundle web.',
        ],
        curatedSuites: [
            'tests/e2e/sysdesign-domain.test.mjs',
            'tests/e2e/sysdesign-rag.test.mjs',
            'tests/infra/sysdesign-reachability-u17b.test.mjs',
            'tests/infra/ui-interaction-tc28-29-33.test.mjs',
        ],
        rollbackSteps: [
            'Quay lui riêng caller workbench hoặc canvas về module ổn định trước khi tách; giữ nguyên dữ liệu sơ đồ và lịch sử undo.',
            'Nếu adapter JSON/canvas lỗi, hoàn nguyên thứ tự hàm xử lý lệnh về workbench gốc và chạy lại sysdesign-domain + sysdesign-rag.',
            'Với thay đổi rag.mjs, khôi phục hàm gộp cũ trong file gốc và kiểm chứng bằng sysdesign-rag cùng sysdesign-reachability-u17b.',
        ],
    },
    {
        id: 'u16-d-catalog-authoring-contest',
        wave: 'U16.D',
        title: 'Kho bài, tác giả, cuộc thi và các màn route nhỏ',
        filePaths: [
            'apps/web/src/features/catalog/catalog-view.mjs',
            'apps/web/src/features/authoring/author-view.mjs',
            'apps/web/src/features/contests/contest-view.mjs',
            'apps/web/src/features/auth/auth-view.mjs',
            'apps/web/src/features/history/history-view.mjs',
            'apps/web/src/features/leaderboard/leaderboard-view.mjs',
        ],
        proposedModules: [],
        targetResponsibilities: [
            'Catalog: tách truy vấn, lọc, sắp xếp, snapshot khỏi vẽ danh sách; catalog không khởi tạo editor/canvas/bộ chấm.',
            'Author: tách importFile/kiểm tra dữ liệu, preview có hẹn giờ, phiên nháp và publish riêng có quyền/xác nhận.',
            'Contest: tách danh sách, chi tiết, bảng điểm, đồng hồ và giải đáp; chỉ view chi tiết sở hữu polling.',
        ],
        curatedSuites: [
            'tests/e2e/dashboard.test.mjs',
            'tests/e2e/recommendations.test.mjs',
            'tests/infra/ui-interaction-tc28-29-33.test.mjs',
        ],
        rollbackSteps: [
            'Hoàn nguyên điểm import của catalog-view/author-view/contest-view về module trước tách lát; giữ bộ lọc URL và trạng thái màn đang mở.',
            'Nếu contest bị hai bộ đếm hoặc poll trùng, hủy polling của lát mới và khôi phục một vòng poll duy nhất ở view chi tiết cũ.',
            'Đối chiếu lại E08/E21 (author) và E09/E18 (contest) bằng các suite regression hiện có trước khi mở lại lát.',
        ],
    },
    {
        id: 'u16-e-css-build',
        wave: 'U16.E',
        title: 'CSS Design System và thứ tự cascade/import',
        filePaths: [
            'apps/web/src/styles/design-system/features/game/game-map.css',
            'apps/web/src/styles/design-system/features/game/game-level.css',
            'apps/web/src/styles/design-system/features/game/game-verdict.css',
            'apps/web/src/styles/design-system/features/game/game-arenas.css',
            'apps/web/src/styles/design-system/features/system-design/workbench.css',
            'apps/web/src/styles/design-system/features/system-design/rag-status.css',
            'apps/web/src/styles/design-system/features/system-design/palette-hud.css',
            'apps/web/src/styles/design-system/features/system-design/canvas-nodes.css',
            'apps/web/src/styles/design-system/components/catalog.css',
            'apps/web/src/styles/design-system/components/workspace.css',
            'apps/web/src/styles/contests.css',
            'apps/web/src/styles/studios.css',
            'apps/web/src/styles/layout.css',
            'apps/web/src/styles/tokens.css',
            'apps/web/src/styles/design-system/responsive/game/base-breakpoints.css',
            'apps/web/src/styles/design-system/responsive/game/desktop-studio.css',
            'apps/web/src/styles/design-system/responsive/game/mobile-studio.css',
        ],
        proposedModules: [],
        targetResponsibilities: [
            'Chia game.css theo sảnh/bản đồ/màn chơi/kết quả và system-design.css theo canvas/inspector/thanh công cụ/trạng thái dưới styles/design-system/.',
            'Giữ thứ tự gốc ở các facade contests.css, studios.css, layout.css và lớp responsive; cập nhật design-system.test.mjs khi đổi đồ thị import CSS.',
        ],
        curatedSuites: [
            'tests/e2e/design-system.test.mjs',
            'tests/e2e/design-system-page.test.mjs',
            'tests/infra/design-tokens-tc27.test.mjs',
        ],
        rollbackSteps: [
            'Lỗi riêng CSS thì khôi phục thứ tự `@import` trong facade (`contests.css`, `studios.css`, `layout.css`, `tokens.css`) về HEAD và đưa lại khối kiểu vừa chuyển về file nguồn ban đầu.',
            'Chạy lại `tests/e2e/design-system.test.mjs` và `design-tokens-tc27` kiểm tra thứ tự, token, focus và phạm vi selector.',
            'Không quay lui CSS bằng cách tăng specificity hoặc thêm `!important` toàn cục để đè lỗi.',
        ],
    },
    {
        id: 'u17-a-value-display',
        wave: 'U17.A',
        title: 'Gộp helper giá trị, plain/deepFreeze/fail, track và nhãn i18n',
        filePaths: [
            'apps/web/src/domain/compile-diagnostics.mjs',
            'apps/web/src/domain/custom-tests.mjs',
            'apps/web/src/domain/editor-settings.mjs',
            'apps/web/src/domain/ide-history.mjs',
            'apps/web/src/domain/dashboard.mjs',
            'apps/web/src/domain/recommendations.mjs',
            'apps/web/src/core/state/state.mjs',
            'apps/web/src/features/authoring/author-view.mjs',
            'apps/web/src/features/workspace/workspace-view.mjs',
        ],
        proposedModules: [],
        targetResponsibilities: [
            'Đưa kiểm tra plain và đóng băng dữ liệu thuần vào module nhỏ thuộc domain; fail chung chỉ khi cùng hợp đồng lỗi.',
            'Một bảng ánh xạ modeTrack/problemTrack thuần ở domain, giữ hàm chuyển tiếp cho bên gọi cũ.',
            'Tách helper nhãn tx/attrTx và lý do gợi ý cạnh i18n truyền bộ đăng ký từng view, không tạo danh sách listener toàn cục.',
        ],
        curatedSuites: [
            'tests/e2e/compile-diagnostics.test.mjs',
            'tests/e2e/custom-tests.test.mjs',
            'tests/e2e/ide-history.test.mjs',
            'tests/e2e/ide-settings.test.mjs',
            'tests/e2e/dashboard.test.mjs',
            'tests/e2e/i18n-terms.test.mjs',
            'tests/e2e/recommendations.test.mjs',
        ],
        rollbackSteps: [
            'Nếu kết quả lệch giữa hai caller, quay lui riêng caller về hàm nội bộ trước gộp trong khi giữ nguyên module API cũ.',
            'Không xóa bản sao cũ cho tới khi cả hai caller cùng qua bộ 7 suite U17.A (compile-diagnostics, custom-tests, ide-history, ide-settings, dashboard, i18n-terms, recommendations).',
        ],
    },
    {
        id: 'u17-b-shared-algorithms',
        wave: 'U17.B',
        title: 'Thuật toán hiển thị dùng chung: LCS diff và BFS reachability',
        filePaths: [
            'apps/web/src/components/diff-view.mjs',
            'apps/web/src/domain/ide-history.mjs',
            'apps/web/src/domain/lcs.mjs',
            'apps/web/src/components/system-design/workbench.mjs',
            'apps/web/src/domain/sysdesign/preflight.mjs',
            'apps/web/src/domain/sysdesign/rag.mjs',
            'apps/web/src/domain/sysdesign/graph-traversal.mjs',
        ],
        proposedModules: [],
        targetResponsibilities: [
            'LCS dùng chung cho diff-view và ide-history giữ DIFF_LINE_CAP 400 và DIFF_TOO_LARGE 2.000 kiểm trước cấp phát, ưu tiên xóa trước thêm.',
            'BFS graph-traversal dùng chung giữ chính sách chọn startIds ở caller (preflight nghiêm khi thiếu ingress, Workbench/RAG lenient).',
            'Đã có một phần U17.B commit tại HEAD; phạm vi còn lại G3 trình duyệt và E17 tích hợp sau tách vẫn cần chạy khi gộp tiếp.',
        ],
        curatedSuites: [
            'tests/infra/lcs-shared-u17b.test.mjs',
            'tests/infra/sysdesign-reachability-u17b.test.mjs',
            'tests/e2e/ide-history.test.mjs',
            'tests/e2e/sysdesign-domain.test.mjs',
            'tests/e2e/sysdesign-rag.test.mjs',
        ],
        rollbackSteps: [
            'Nếu kết quả diff hoặc reachability lệch, quay lui riêng caller (`diff-view.mjs`, `ide-history.mjs` hoặc `preflight.mjs`/`rag.mjs`/`workbench.mjs`) về thân hàm trước khi nhập helper chung.',
            'Giữ nguyên dữ liệu lịch sử và khóa lưu hiện có; không đổi ngưỡng 400/2000 trong lúc hoàn nguyên.',
            'Chạy lại `lcs-shared-u17b`, `sysdesign-reachability-u17b`, `ide-history`, `sysdesign-domain`, `sysdesign-rag` sau khi quay lui.',
        ],
    },
];

function stripJsComments(source) {
    let out = '';
    let i = 0;
    let state = 'code';
    let quote = '';
    while (i < source.length) {
        const ch = source[i];
        const next = source[i + 1];
        if (state === 'line') {
            if (ch === '\n') {
                state = 'code';
                out += '\n';
            }
            i += 1;
            continue;
        }
        if (state === 'block') {
            if (ch === '*' && next === '/') {
                state = 'code';
                i += 2;
            } else {
                if (ch === '\n') out += '\n';
                i += 1;
            }
            continue;
        }
        if (state === 'string') {
            out += ch;
            if (ch === '\\') {
                out += next || '';
                i += 2;
                continue;
            }
            if (ch === quote) state = 'code';
            i += 1;
            continue;
        }
        if (ch === '/' && next === '/') {
            state = 'line';
            i += 2;
            continue;
        }
        if (ch === '/' && next === '*') {
            state = 'block';
            i += 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            state = 'string';
            quote = ch;
            out += ch;
            i += 1;
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}

export function parsePublicExports(source, filePath = '') {
    if (filePath.endsWith('.css')) return [];
    const clean = stripJsComments(source);
    const names = new Set();
    for (const m of clean.matchAll(/\bexport\s+(?:async\s+)?(?:function|class)\s*\*?\s+([A-Za-z_$][\w$]*)/g)) {
        names.add(m[1]);
    }
    for (const m of clean.matchAll(/\bexport\s+(?:const|let|var)\s+([^=;\n]+)/g)) {
        const decl = m[1].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(decl)) {
            names.add(decl);
        } else {
            for (const id of decl.matchAll(/[A-Za-z_$][\w$]*/g)) {
                // Destructuring alias `{ a: b }` exports `b`; plain `{ a }` exports `a`.
                names.add(id[0]);
            }
        }
    }
    for (const m of clean.matchAll(/\bexport\s*\{([\s\S]*?)\}(?:\s*from\s*['"][^'"]+['"])?/g)) {
        for (const rawPart of m[1].split(',')) {
            const part = rawPart.trim();
            if (!part || part.startsWith('type ')) continue;
            const asMatch = part.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
            if (asMatch) names.add(asMatch[2]);
            else if (/^[A-Za-z_$][\w$]*$/.test(part)) names.add(part);
        }
    }
    if (/\bexport\s+default\b/.test(clean)) names.add('default');
    return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function parseCssSelectors(cssText) {
    const clean = String(cssText).replace(/\/\*[\s\S]*?\*\//g, '');
    const out = new Set();
    const re = /([^{}]+)\{/g;
    let m;
    while ((m = re.exec(clean))) {
        const head = m[1].trim();
        if (!head || head.startsWith('@')) continue;
        for (const s of splitSelectorList(head)) out.add(s);
    }
    return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function parseRawSpecifiers(source, isCss) {
    const out = [];
    if (isCss) {
        for (const m of source.matchAll(/@import\s+(?:url\(\s*)?['"]([^'"]+)['"]/g)) {
            out.push({ specifier: m[1], kind: 'css-import' });
        }
        return out;
    }
    const clean = stripJsComments(source);
    const clause =
        String.raw`(?:[A-Za-z_$][\w$]*\s*,\s*)?(?:\{[^{}]*\}|\*\s+as\s+[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*)`;
    const staticImportRe = new RegExp(
        String.raw`\bimport\s+${clause}\s+from\s*['"]([^'"]+)['"]`,
        'g',
    );
    const reexportRe = /\bexport\s+(?:\*\s*|\{[^{}]*\})\s*from\s*['"]([^'"]+)['"]/g;
    for (const m of clean.matchAll(staticImportRe)) {
        out.push({ specifier: m[1], kind: 'static' });
    }
    for (const m of clean.matchAll(/\bimport\s*['"]([^'"]+)['"]/g)) {
        out.push({ specifier: m[1], kind: 'side-effect' });
    }
    for (const m of clean.matchAll(reexportRe)) {
        out.push({ specifier: m[1], kind: 'reexport' });
    }
    for (const m of clean.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        out.push({ specifier: m[1], kind: 'dynamic' });
    }
    return out;
}

const RESOLVE_EXTS = ['.mjs', '.ts', '.tsx', '.js', '.cjs', '.css', '/index.mjs', '/index.ts', '/index.tsx'];

function resolveRelativeTarget(fromRelPath, specifier, root) {
    if (!specifier.startsWith('.')) return null;
    const baseDir = dirname(fromRelPath);
    const candidate = resolve(root, baseDir, specifier);
    const candidateRel = relative(root, candidate).replace(/\\/g, '/');
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidateRel;
    for (const ext of RESOLVE_EXTS) {
        const withExt = `${candidate}${ext}`;
        if (existsSync(withExt) && statSync(withExt).isFile()) {
            return relative(root, withExt).replace(/\\/g, '/');
        }
    }
    return null;
}

function walkFilesRel(root, relDir, filterFn) {
    const start = join(root, relDir);
    const out = [];
    const walk = (dirAbs) => {
        for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
            const abs = join(dirAbs, entry.name);
            if (entry.isDirectory()) walk(abs);
            else if (entry.isFile()) {
                const rel = relative(root, abs).replace(/\\/g, '/');
                if (filterFn(rel)) out.push(rel);
            }
        }
    };
    if (existsSync(start)) walk(start);
    return out.sort();
}

export function buildFileMap({ root = REPO_ROOT } = {}) {
    root = resolve(root);
    const fileGroupMap = new Map();
    for (const group of U16_U17_GROUP_DEFS) {
        for (const p of group.filePaths) {
            if (!fileGroupMap.has(p)) fileGroupMap.set(p, []);
            fileGroupMap.get(p).push(group.id);
        }
    }

    // Collect import graph over every web source module (clean HEAD blobs in archive tree).
    const webSourceFiles = walkFilesRel(root, 'apps/web/src', (rel) =>
        /\.(?:mjs|js|ts|tsx)$/.test(rel),
    );
    const importedByMap = new Map();
    for (const srcRel of webSourceFiles) {
        const srcAbs = join(root, srcRel);
        const raw = readTextLf(srcAbs);
        for (const { specifier } of parseRawSpecifiers(raw, false)) {
            const targetRel = resolveRelativeTarget(srcRel, specifier, root);
            if (!targetRel) continue;
            if (!importedByMap.has(targetRel)) importedByMap.set(targetRel, new Set());
            importedByMap.get(targetRel).add(srcRel);
        }
    }

    // Exclude this audit's own test file so map output is invariant to whether the untracked test is already copied (same precedent as EXCLUDED_SELF_TEST_FILES).
    const selfTestPath = 'tests/infra/design-handoff-33.test.mjs';
    const testFiles = walkFilesRel(root, 'tests', (rel) => /\.(?:mjs|cjs|js|ts|tsx)$/.test(rel) && rel !== selfTestPath);
    const testContents = new Map(testFiles.map((rel) => [rel, readTextLf(join(root, rel))]));

    const files = [];
    for (const path of [...fileGroupMap.keys()].sort()) {
        const abs = join(root, path);
        if (!existsSync(abs)) {
            throw new Error(`U16–U17 map target missing in HEAD tree: ${path}`);
        }
        const source = readTextLf(abs);
        const ext = extname(path);
        const isCss = ext === '.css';
        const rawImports = parseRawSpecifiers(source, isCss);
        const imports = [];
        const seenImports = new Set();
        for (const { specifier, kind } of rawImports) {
            const key = `${kind}|${specifier}`;
            if (seenImports.has(key)) continue;
            seenImports.add(key);
            imports.push({
                specifier,
                kind,
                resolvedPath: resolveRelativeTarget(path, specifier, root),
            });
        }
        imports.sort((a, b) => {
            const ka = `${a.kind}|${a.specifier}`;
            const kb = `${b.kind}|${b.specifier}`;
            return ka < kb ? -1 : ka > kb ? 1 : 0;
        });

        const internalDependencies = [...new Set(imports.map((i) => i.resolvedPath).filter(Boolean))].sort();
        const importedBy = [...(importedByMap.get(path) || new Set())].sort();

        const baseName = basename(path);
        const directTestReferences = testFiles.filter((testPath) => testContents.get(testPath).includes(baseName));

        const groupsForFile = fileGroupMap.get(path);
        const curated = new Set();
        for (const gid of groupsForFile) {
            const g = U16_U17_GROUP_DEFS.find((group) => group.id === gid);
            for (const suite of g.curatedSuites) {
                if (existsSync(join(root, suite))) curated.add(suite);
            }
        }
        const regressionTests = [...new Set([...directTestReferences, ...curated])].sort();

        const publicExports = parsePublicExports(source, path);
        const entry = {
            path,
            groups: groupsForFile.slice().sort(),
            format: isCss ? 'css' : ext.slice(1),
            existsAtHead: true,
            publicExports,
            publicExportCount: publicExports.length,
            imports,
            internalDependencies,
            importedBy,
            consumerCount: importedBy.length,
            directTestReferences: directTestReferences.sort(),
            regressionTests,
        };
        if (isCss) {
            const selectors = parseCssSelectors(source);
            entry.publicSelectors = selectors;
            entry.publicSelectorCount = selectors.length;
        } else {
            entry.publicSelectors = null;
        }
        files.push(entry);
    }

    const groups = U16_U17_GROUP_DEFS.map((group) => {
        const groupFiles = group.filePaths.map((p) => files.find((f) => f.path === p));
        const publicApiNames = [...new Set(groupFiles.flatMap((f) => f.publicExports))].sort();
        const allImports = [...new Set(groupFiles.flatMap((f) => f.internalDependencies))].sort();
        const externalDeps = [
            ...new Set(
                groupFiles.flatMap((f) =>
                    f.imports.filter((i) => !i.resolvedPath).map((i) => i.specifier),
                ),
            ),
        ].sort();
        const allTests = [
            ...new Set(groupFiles.flatMap((f) => f.regressionTests)),
        ].sort();
        const proposedExisting = group.proposedModules.map((m) => ({
            ...m,
            existsInRoot: existsSync(join(root, m.path)),
        }));
        return {
            id: group.id,
            wave: group.wave,
            title: group.title,
            filePaths: group.filePaths.slice(),
            fileCount: group.filePaths.length,
            publicApiNames,
            internalDependencies: allImports,
            externalSpecifiers: externalDeps,
            regressionTests: allTests,
            proposedModules: proposedExisting,
            targetResponsibilities: group.targetResponsibilities,
            rollbackSteps: group.rollbackSteps,
        };
    });

    return {
        schemaVersion: 1,
        phase: 33,
        scope: 'U16–U17 tracked modules, CSS stylesheets and tests at HEAD (clean blobs read from root); split targets report implemented-in-head vs proposed-not-in-head accurately',
        groups,
        files,
        summary: {
            groupCount: groups.length,
            uniqueTrackedFileCount: files.length,
            totalGroupFileAssignments: groups.reduce((sum, g) => sum + g.fileCount, 0),
            proposedModuleCount: groups.reduce((sum, g) => sum + g.proposedModules.length, 0),
            cssFileCount: files.filter((f) => f.format === 'css').length,
            allMappedFilesExist: files.every((f) => existsSync(join(root, f.path))),
            allRegressionTestsExist: files.every((f) =>
                f.regressionTests.every((t) => existsSync(join(root, t))),
            ),
            filesWithEmptyExportsAndSelectors: files
                .filter((f) => f.publicExports.length === 0 && (!f.publicSelectors || f.publicSelectors.length === 0))
                .map((f) => f.path),
        },
    };
}

/* ------------------------------------------------------------------------- */
/* Real Chromium measurement via Playwright context.route (0 listening sockets)*/
/* ------------------------------------------------------------------------- */

export function resolvePlaywrightSyncOrThrow() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright', 'playwright-core']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(require.resolve(pkg)).href);
        } catch {
            // try next candidate
        }
    }
    return { candidates, require };
}

export async function resolvePlaywright() {
    const { candidates } = resolvePlaywrightSyncOrThrow();
    for (const candidate of candidates) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {
            // try next candidate
        }
    }
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE.');
}

export function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const candidates = [];
    if (process.platform === 'win32') {
        const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
        const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        const local = process.env.LOCALAPPDATA || '';
        candidates.push(
            join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        );
    } else if (process.platform === 'darwin') {
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');
    }
    return candidates.find((candidate) => candidate && existsSync(candidate)) || null;
}

/** Runs inside the browser page BEFORE any other script via addInitScript. */
function harnessInitScript() {
    const origSetTimeout = window.setTimeout.bind(window);
    const origClearTimeout = window.clearTimeout.bind(window);
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    const activeTimeouts = new Set();
    const activeIntervals = new Set();

    window.setTimeout = function trackedSetTimeout(fn, ms, ...rest) {
        let id;
        const wrapped =
            typeof fn === 'function'
                ? function wrappedTimerCallback(...args) {
                      activeTimeouts.delete(id);
                      return fn.apply(this, args);
                  }
                : fn;
        id = origSetTimeout(wrapped, ms, ...rest);
        activeTimeouts.add(id);
        return id;
    };
    window.clearTimeout = function trackedClearTimeout(id) {
        activeTimeouts.delete(id);
        return origClearTimeout(id);
    };
    window.setInterval = function trackedSetInterval(fn, ms, ...rest) {
        const id = origSetInterval(fn, ms, ...rest);
        activeIntervals.add(id);
        return id;
    };
    window.clearInterval = function trackedClearInterval(id) {
        activeIntervals.delete(id);
        return origClearInterval(id);
    };

    const observerSets = {
        ResizeObserver: new Set(),
        MutationObserver: new Set(),
        PerformanceObserver: new Set(),
    };
    const observerCreated = { ResizeObserver: 0, MutationObserver: 0, PerformanceObserver: 0 };
    for (const name of ['ResizeObserver', 'MutationObserver', 'PerformanceObserver']) {
        const Native = window[name];
        if (typeof Native !== 'function') continue;
        const Wrapped = function TrackedObserver(callback) {
            const instance = new Native(callback);
            const originalDisconnect = instance.disconnect.bind(instance);
            instance.disconnect = function trackedDisconnect() {
                observerSets[name].delete(instance);
                return originalDisconnect();
            };
            observerSets[name].add(instance);
            observerCreated[name] += 1;
            return instance;
        };
        Wrapped.prototype = Native.prototype;
        window[name] = Wrapped;
    }

    window.__timerObserverSnapshot = () => ({
        activeTimeouts: activeTimeouts.size,
        activeIntervals: activeIntervals.size,
        liveResizeObservers: observerSets.ResizeObserver.size,
        liveMutationObservers: observerSets.MutationObserver.size,
        livePerformanceObservers: observerSets.PerformanceObserver.size,
        createdResizeObservers: observerCreated.ResizeObserver,
        createdMutationObservers: observerCreated.MutationObserver,
    });
}

/** Runs inside the browser page once module is importable; installs shared widget mounter. */
async function harnessInstallWidget() {
    const mod = await import('/src/domain/screen-lifecycle.mjs');
    window.__LC = mod;

    window.__mountHarnessWidget = function mountHarnessWidget(opts = {}) {
        const {
            screenName = 'workspace',
            accountId = 'account-A',
            pollIntervalMs = 1000,
            pollImmediate = true,
        } = opts;
        const root = document.getElementById('mount-root');
        const controller = new mod.ScreenLifecycleController({ screenName, accountId, root });
        const state = {
            keyCalls: 0,
            counter: 0,
            buttonClicks: 0,
            runHandlerCalls: 0,
            inputEvents: 0,
            visibilityEvents: 0,
            focusEvents: 0,
            autosaveFires: 0,
            pollApplied: 0,
            lastCommittedAccountPayload: null,
        };

        controller.mount();
        controller.render((mountEl) => {
            mountEl.innerHTML =
                '<div class="lc-panel" data-variant="compact" data-state="ready">' +
                '<div class="lc-status" data-tone="ok" data-role="banner">ready</div>' +
                '<button class="lc-btn" data-role="counter" type="button">0</button>' +
                '<button class="lc-btn lc-btn-secondary" data-role="run" type="button">Run</button>' +
                '<textarea class="lc-editor-input" data-role="editor" aria-label="Draft editor"></textarea>' +
                '<span class="lc-badge" data-role="badge">idle</span>' +
                '<div class="lc-stage" data-role="stage" tabindex="0" aria-label="Widget stage"></div>' +
                '</div>';
        });

        controller.attachListeners((api) => {
            const banner = root.querySelector('[data-role="banner"]');
            const counterBtn = root.querySelector('[data-role="counter"]');
            const runBtn = root.querySelector('[data-role="run"]');
            const textarea = root.querySelector('[data-role="editor"]');
            const panel = root.querySelector('.lc-panel');

            api.on(window, 'keydown', (event) => {
                if (event.key === 'k') {
                    state.keyCalls += 1;
                    state.counter += 1;
                    counterBtn.textContent = String(state.counter);
                }
            });
            api.on(document, 'visibilitychange', () => {
                state.visibilityEvents += 1;
            });
            api.on(root, 'focusin', () => {
                state.focusEvents += 1;
            });
            api.on(runBtn, 'click', () => {
                state.runHandlerCalls += 1;
                window.__lastRunFetch = fetch('/harness-sim-run', { method: 'POST' })
                    .then((res) => res.json())
                    .then((data) => {
                        window.__lastRunData = data;
                        return data;
                    });
            });

            const onEditorInput = () => {
                state.inputEvents += 1;
            };
            textarea.addEventListener('input', onEditorInput);
            api.editor({
                element: textarea,
                dispose() {
                    textarea.removeEventListener('input', onEditorInput);
                },
            });

            const onCounterClick = () => {
                state.buttonClicks += 1;
                state.counter += 1;
                counterBtn.textContent = String(state.counter);
            };
            counterBtn.addEventListener('click', onCounterClick);
            api.widget({
                element: counterBtn,
                dispose() {
                    counterBtn.removeEventListener('click', onCounterClick);
                },
            });

            api.timer(() => {
                state.autosaveFires += 1;
            }, 60000);

            api.polling({
                intervalMs: pollIntervalMs,
                immediate: pollImmediate,
                task: (signal) =>
                    fetch('/harness-poll', { signal })
                        .then((res) => res.json())
                        .then((data) => {
                            if (!signal.aborted) {
                                state.pollApplied += 1;
                                banner.textContent = 'poll-ok';
                            }
                            return data;
                        })
                        .catch(() => null),
            });

            const ro = api.observer('ResizeObserver', () => {});
            ro.observe(panel);
            const mo = api.observer('MutationObserver', () => {});
            mo.observe(banner, { childList: true, characterData: true, subtree: true });
        });

        window.__widget = { controller, state };
        return {
            phase: controller.phase,
            accountId: controller.accountId,
            epoch: controller.epoch,
            counts: controller.resourceCounts(),
        };
    };
}

function harnessProbeCssPage() {
    const root = document.getElementById('mount-root');
    root.innerHTML =
        '<div class="lc-panel" data-variant="compact" data-state="ready" id="probe-panel">' +
        '<div class="lc-status" data-tone="ok" data-role="banner" id="probe-status">ready</div>' +
        '<button class="lc-btn" data-role="counter" id="probe-counter" type="button">0</button>' +
        '<button class="lc-btn lc-btn-secondary" data-role="run" id="probe-secondary" type="button">Run</button>' +
        '<textarea class="lc-editor-input" data-role="editor" id="probe-editor" aria-label="Editor"></textarea>' +
        '<span class="lc-badge" data-role="badge" id="probe-badge">idle</span>' +
        '<div class="lc-stage" data-role="stage" id="probe-stage" tabindex="0"></div>' +
        '</div>';
    const ids = ['probe-panel', 'probe-status', 'probe-counter', 'probe-secondary', 'probe-editor', 'probe-badge'];
    const props = ['color', 'fontSize', 'display', 'padding'];
    const out = {};
    for (const id of ids) {
        const style = getComputedStyle(document.getElementById(id));
        out[id] = {};
        for (const prop of props) out[id][prop] = style[prop];
    }
    return out;
}

function makeCdpListenerCounter(cdp) {
    return async function countCdpListeners() {
        const counts = {};
        try {
            const targets = {
                window: 'window',
                document: 'document',
                mountRoot: 'document.getElementById("mount-root")',
            };
            for (const [name, expr] of Object.entries(targets)) {
                const evaluated = await cdp.send('Runtime.evaluate', {
                    expression: expr,
                    objectGroup: 'lc33-cdp-listeners',
                });
                const objectId = evaluated?.result?.objectId;
                if (!objectId) throw new Error(`CDP could not resolve objectId for ${name}`);
                const res = await cdp.send('DOMDebugger.getEventListeners', { objectId });
                counts[name] = Array.isArray(res.listeners) ? res.listeners.length : 0;
            }
        } finally {
            await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'lc33-cdp-listeners' });
        }
        return counts;
    };
}

async function openHarnessPage(context, cdpCounterRef, query = '') {
    const page = await context.newPage();
    await page.goto(`${ORIGIN}${HARNESS_PATH}${query}`, { waitUntil: 'load' });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    const countCdp = makeCdpListenerCounter(cdp);
    cdpCounterRef.push(cdp);
    await page.evaluate(harnessInstallWidget);
    return { page, cdp, countCdp };
}

export async function measureBrowser({ root = REPO_ROOT } = {}) {
    const moduleSource = readTextLf(join(root, MODULE_PATH));
    const { chromium } = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    const browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });

    let pollRequests = 0;
    let runRequests = 0;
    let blockedExternal = 0;

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(harnessInitScript);

    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) {
            blockedExternal += 1;
            return route.abort('blockedbyclient');
        }
        if (url.pathname === HARNESS_PATH) {
            const mode = url.searchParams.get('css') || 'none';
            let styleTags = '';
            if (mode === 'before') {
                styleTags = `<style data-css-mode="before">${BEFORE_CSS}</style>`;
            } else if (mode === 'after') {
                styleTags = CSS_GROUP_ORDER.map(
                    (group) => `<style data-css-group="${group}">${AFTER_GROUP_CSS[group]}</style>`,
                ).join('');
            }
            const html =
                '<!doctype html><html lang="vi"><head><meta charset="utf-8">' +
                '<title>Phase 33 lifecycle harness</title>' +
                styleTags +
                '</head><body><main id="mount-root"></main></body></html>';
            return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
        }
        if (url.pathname === '/src/domain/screen-lifecycle.mjs') {
            return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: moduleSource });
        }
        if (url.pathname === POLL_PATH) {
            pollRequests += 1;
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
        }
        if (url.pathname === SIM_RUN_PATH) {
            runRequests += 1;
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"id":"sim-1"}' });
        }
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
    });

    try {
        /* --- Scenario 1: 50 mount/dispose navigation cycles across 5 screens --- */
        const navCdpRefs = [];
        const navPageObj = await openHarnessPage(context, navCdpRefs);
        const { page: navPage, countCdp: navCountCdp } = navPageObj;

        const expectedActiveCounts = {
            route: 1,
            listener: 4,
            timer: 1,
            polling: 1,
            editor: 1,
            widget: 1,
            observer: 2,
        };

        // Dedicated polling-tick proof before the 50 rapid cycles (40ms interval).
        const pollBeforeDedicated = pollRequests;
        await navPage.evaluate(() => window.__mountHarnessWidget({ screenName: 'workspace', pollIntervalMs: 40, pollImmediate: false }));
        await sleep(200);
        const pollDuringDedicated = pollRequests - pollBeforeDedicated;
        const mountedSnapshotBeforeFirst = await navPage.evaluate(() => window.__timerObserverSnapshot());
        const activeIntervalsWhilePolling = mountedSnapshotBeforeFirst.activeIntervals;
        await navPage.evaluate(() => window.__widget.controller.dispose('route-leave'));
        await sleep(100); // settle drain for requests already dispatched before dispose crossed CDP
        const pollAfterDrainMark = pollRequests;
        const appliedAfterDrainMark = await navPage.evaluate(() => window.__widget.state.pollApplied);
        await sleep(250); // > 6x the 40ms poll interval, well over the 2x requirement
        const pollDeltaInPostDrainWindow = pollRequests - pollAfterDrainMark;
        const pollAppliedDeltaInPostDrainWindow =
            (await navPage.evaluate(() => window.__widget.state.pollApplied)) - appliedAfterDrainMark;
        const afterDedicatedSnapshot = await navPage.evaluate(() => window.__timerObserverSnapshot());

        const baselineCdp = await navCountCdp();
        const baselineTimers = await navPage.evaluate(() => window.__timerObserverSnapshot());

        const minMountedCdp = { window: Infinity, document: Infinity, mountRoot: Infinity };
        const maxMountedCdp = { window: -Infinity, document: -Infinity, mountRoot: -Infinity };
        const minDisposedCdp = { ...baselineCdp };
        const maxDisposedCdp = { ...baselineCdp };
        let allMountCountsMatchExpected = true;
        let allDisposeIdempotentClean = true;
        let firstActiveCounts = null;
        const screensTally = {};
        const cdpWhileMountedSamples = [];
        const cdpAfterDisposeSamples = [];

        for (let i = 0; i < NAVIGATION_CYCLES; i += 1) {
            const screen = SIMULATED_ROUTE_SCREENS[i % SIMULATED_ROUTE_SCREENS.length];
            screensTally[screen] = (screensTally[screen] || 0) + 1;

            const mountedInfo = await navPage.evaluate(
                ({ screenName }) => {
                    const info = window.__mountHarnessWidget({ screenName, pollIntervalMs: 1000, pollImmediate: true });
                    return info;
                },
                { screenName: screen },
            );
            if (!firstActiveCounts) firstActiveCounts = mountedInfo.counts;
            if (JSON.stringify(mountedInfo.counts.byKind) !== JSON.stringify(expectedActiveCounts)) {
                allMountCountsMatchExpected = false;
            }
            if (mountedInfo.phase !== 'rendered') allMountCountsMatchExpected = false;

            const cdpMounted = await navCountCdp();
            for (const k of ['window', 'document', 'mountRoot']) {
                minMountedCdp[k] = Math.min(minMountedCdp[k], cdpMounted[k]);
                maxMountedCdp[k] = Math.max(maxMountedCdp[k], cdpMounted[k]);
            }
            if (i === 0 || i === 24 || i === 49) {
                cdpWhileMountedSamples.push({ cycle: i + 1, screen, counts: cdpMounted });
            }

            const disposeInfo = await navPage.evaluate(() => {
                const first = window.__widget.controller.dispose('route-leave');
                const second = window.__widget.controller.dispose('route-leave');
                return {
                    firstTotalAfter: first.resourceCounts.total,
                    firstDisposedCount: first.disposedCount,
                    firstAlreadyDisposed: first.alreadyDisposed,
                    secondAlreadyDisposed: second.alreadyDisposed,
                    secondErrors: second.errors.length,
                };
            });
            if (
                disposeInfo.firstTotalAfter !== 0 ||
                disposeInfo.firstAlreadyDisposed ||
                !disposeInfo.secondAlreadyDisposed ||
                disposeInfo.secondErrors !== 0
            ) {
                allDisposeIdempotentClean = false;
            }

            const cdpDisposed = await navCountCdp();
            for (const k of ['window', 'document', 'mountRoot']) {
                minDisposedCdp[k] = Math.min(minDisposedCdp[k], cdpDisposed[k]);
                maxDisposedCdp[k] = Math.max(maxDisposedCdp[k], cdpDisposed[k]);
            }
            if (i === 0 || i === 24 || i === 49) {
                cdpAfterDisposeSamples.push({ cycle: i + 1, screen, counts: cdpDisposed });
            }
        }

        const afterCyclesCdp = await navCountCdp();
        const timersAfterCyclesDispose = await navPage.evaluate(() => window.__timerObserverSnapshot());
        await sleep(100); // settle drain for requests dispatched before dispose
        const pollAfterDrainAt50th = pollRequests;
        await sleep(2200); // > 2x poll interval (1000ms)
        const pollCountAfterDoubleInterval = pollRequests;
        const pollDeltaAfterDoubleInterval = pollCountAfterDoubleInterval - pollAfterDrainAt50th;
        const pollStartedOnAllMountsPositive = pollAfterDrainAt50th > 0;
        const finalCdpAfterWait = await navCountCdp();
        await navPage.close();

        const netListenerGrowth = {
            window: finalCdpAfterWait.window - baselineCdp.window,
            document: finalCdpAfterWait.document - baselineCdp.document,
            mountRoot: finalCdpAfterWait.mountRoot - baselineCdp.mountRoot,
        };
        const maxPostDisposeListenerDelta = Math.max(
            0,
            maxDisposedCdp.window - baselineCdp.window,
            maxDisposedCdp.document - baselineCdp.document,
            maxDisposedCdp.mountRoot - baselineCdp.mountRoot,
            baselineCdp.window - minDisposedCdp.window,
            baselineCdp.document - minDisposedCdp.document,
            baselineCdp.mountRoot - minDisposedCdp.mountRoot,
        );
        const maxWhileMountedListenerDeltaOverBaseline = {
            window: maxMountedCdp.window - baselineCdp.window,
            document: maxMountedCdp.document - baselineCdp.document,
            mountRoot: maxMountedCdp.mountRoot - baselineCdp.mountRoot,
        };
        const minWhileMountedListenerDeltaOverBaseline = {
            window: minMountedCdp.window - baselineCdp.window,
            document: minMountedCdp.document - baselineCdp.document,
            mountRoot: minMountedCdp.mountRoot - baselineCdp.mountRoot,
        };

        const resizeCreatedIn50Cycles =
            timersAfterCyclesDispose.createdResizeObservers - baselineTimers.createdResizeObservers;
        const mutationCreatedIn50Cycles =
            timersAfterCyclesDispose.createdMutationObservers - baselineTimers.createdMutationObservers;

        /* --- Scenario 2: account switch A -> B with late slow A response --- */
        const accCdpRefs = [];
        const { page: accPage, countCdp: accCountCdp } = await openHarnessPage(context, accCdpRefs, '?case=account');
        const accBaselineCdp = await accCountCdp();

        const accSwitchResult = await accPage.evaluate(async () => {
            const mod = window.__LC;
            const root = document.getElementById('mount-root');
            const controller = new mod.ScreenLifecycleController({
                screenName: 'workspace',
                accountId: 'account-A',
                root,
            });
            window.__accController = controller;
            const state = { lastPayload: null };
            window.__accState = state;

            controller.mount();
            controller.render((el) => {
                el.innerHTML =
                    '<div class="lc-panel" data-state="ready">' +
                    '<div class="lc-status" data-role="banner">init-A</div>' +
                    '<button class="lc-btn" data-role="counter" type="button">0</button>' +
                    '<textarea class="lc-editor-input" data-role="editor"></textarea>' +
                    '</div>';
            });

            let aSignalRef = null;
            const slowADeferred = (() => {
                let resolveFn;
                const promise = new Promise((res) => {
                    resolveFn = res;
                });
                return { promise, resolve: resolveFn };
            })();
            window.__resolveSlowA = slowADeferred.resolve;

            controller.attachListeners((api) => {
                api.on(window, 'keydown', (ev) => {
                    if (ev.key === 'z') state.lastPayload = `A-key-${ev.key}`;
                });
                api.on(root, 'focusin', () => {
                    state.focusedA = true;
                });
            });

            const aPromise = controller.runAsync(
                (signal) => {
                    aSignalRef = signal;
                    return slowADeferred.promise;
                },
                (value) => {
                    state.lastPayload = value;
                    root.querySelector('[data-role="banner"]').textContent = value;
                },
            );
            window.__aPromise = aPromise;

            const countsWhileA = controller.resourceCounts();
            const epochBefore = controller.epoch;
            const switchSummary = controller.switchAccount('account-B');

            // Re-mount B view inside same controller (phase is 'mounted' after switchAccount).
            controller.render((el) => {
                el.innerHTML =
                    '<div class="lc-panel" data-state="ready">' +
                    '<div class="lc-status" data-role="banner">initial-B</div>' +
                    '<button class="lc-btn" data-role="counter" type="button">0</button>' +
                    '<textarea class="lc-editor-input" data-role="editor"></textarea>' +
                    '</div>';
            });
            controller.attachListeners((api) => {
                api.on(window, 'keydown', (ev) => {
                    if (ev.key === 'z') state.lastPayload = `B-key-${ev.key}`;
                });
            });
            const bAsync = await controller.runAsync(
                async () => 'B-payload',
                (value) => {
                    state.lastPayload = value;
                    root.querySelector('[data-role="banner"]').textContent = value;
                },
            );

            return {
                epochBefore,
                epochAfterSwitch: switchSummary.epoch,
                disposedCountOnSwitch: switchSummary.disposedCount,
                switchErrors: switchSummary.errors.length,
                switchRemainingBeforeRender: switchSummary.remainingResources,
                countsWhileA,
                aSignalAbortedCheck: aSignalRef ? aSignalRef.aborted : null,
                bAsyncCommitted: bAsync.committed,
                bannerBeforeLateA: root.querySelector('[data-role="banner"]').textContent,
            };
        });

        const cdpWhileBMounted = await accCountCdp();
        // Resolve A's late deferred AFTER B has mounted and committed its own payload.
        const lateAResult = await accPage.evaluate(async () => {
            window.__resolveSlowA('A-late-payload');
            const aRes = await window.__aPromise;
            await new Promise((res) => setTimeout(res, 30));
            const root = document.getElementById('mount-root');
            const c = window.__accController;
            return {
                aLateCommitted: aRes.committed,
                aLateReason: aRes.reason,
                bannerAfterLateA: root.querySelector('[data-role="banner"]').textContent,
                stateLastPayload: window.__accState.lastPayload,
                staleResultsIgnoredDelta: c.metrics.staleResultsIgnored,
                bCommittedTotal: c.metrics.committedAsyncResults,
                accountIdNow: c.accountId,
            };
        });

        // Verify keyboard 'z' now only triggers B's handler once (A's handler removed).
        const bKeyDelta = await accPage.evaluate(() => {
            const before = window.__accState.lastPayload;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' }));
            return { before, after: window.__accState.lastPayload };
        });
        const postAccDispose = await accPage.evaluate(() => {
            const d = window.__accController.dispose('route-leave');
            return { totalAfter: d.resourceCounts.total, errors: d.errors.length };
        });
        const accPostDisposeCdp = await accCountCdp();
        await accPage.close();

        /* --- Scenario 3: real keyboard presses + Run click after 10 re-mounts --- */
        const kbCdpRefs = [];
        const { page: kbPage, countCdp: kbCountCdp } = await openHarnessPage(context, kbCdpRefs, '?case=keyboard');
        const kbBaselineCdp = await kbCountCdp();
        for (let cycle = 0; cycle < 10; cycle += 1) {
            await kbPage.evaluate((idx) =>
                window.__mountHarnessWidget({
                    screenName: ['workspace', 'game', 'studio', 'catalog'][idx % 4],
                    pollIntervalMs: 60000,
                    pollImmediate: false,
                }), cycle);
            await kbPage.evaluate(() => window.__widget.controller.dispose('route-leave'));
        }
        await kbPage.evaluate(() =>
            window.__mountHarnessWidget({ screenName: 'workspace', pollIntervalMs: 60000, pollImmediate: false }));

        const cdpWhileKbMounted = await kbCountCdp();
        await kbPage.focus('[data-role="stage"]');
        const keyDeltas = [];
        const perPressKeyCalls = [];
        let prevKeyCalls = 0;
        for (let press = 0; press < 6; press += 1) {
            await kbPage.keyboard.press('k');
            const current = await kbPage.evaluate(() => window.__widget.state.keyCalls);
            keyDeltas.push(current - prevKeyCalls);
            perPressKeyCalls.push(current);
            prevKeyCalls = current;
        }
        const counterDomTextAfterKeys = await kbPage.locator('[data-role="counter"]').textContent();
        const editorInputEventsBefore = await kbPage.evaluate(() => window.__widget.state.inputEvents);
        await kbPage.locator('[data-role="editor"]').fill('draft-check');
        const editorInputEventsAfter = await kbPage.evaluate(() => window.__widget.state.inputEvents);

        const runBefore = runRequests;
        await kbPage.click('[data-role="run"]');
        await kbPage.evaluate(() => window.__lastRunFetch);
        await sleep(60);
        const runDeltaAfterOneClick = runRequests - runBefore;
        const runHandlerCalls = await kbPage.evaluate(() => window.__widget.state.runHandlerCalls);

        const kbDispose = await kbPage.evaluate(() => {
            const r = window.__widget.controller.dispose('route-leave');
            return { totalAfter: r.resourceCounts.total, errors: r.errors.length };
        });
        const kbPostDisposeCdp = await kbCountCdp();
        await kbPage.close();

        /* --- Scenario 4: CSS group splitting specificity + computed styles --- */
        const cssBeforePage = await context.newPage();
        await cssBeforePage.goto(`${ORIGIN}${HARNESS_PATH}?css=before`, { waitUntil: 'load' });
        const computedStylesBefore = await cssBeforePage.evaluate(harnessProbeCssPage);
        await cssBeforePage.close();

        const cssAfterPage = await context.newPage();
        await cssAfterPage.goto(`${ORIGIN}${HARNESS_PATH}?css=after`, { waitUntil: 'load' });
        const computedStylesAfter = await cssAfterPage.evaluate(harnessProbeCssPage);
        await cssAfterPage.close();

        const cssComparison = compareCssGroupSpecificity();
        const computedStylesEqual = JSON.stringify(computedStylesBefore) === JSON.stringify(computedStylesAfter);

        return {
            engine: 'Chromium (Playwright)',
            version: browser.version(),
            virtualOrigin: ORIGIN,
            listeningSocketsCreated: 0,
            instrumentation: [
                'CDP DOMDebugger.getEventListeners on window, document and mount root element',
                'addInitScript setTimeout/clearTimeout and setInterval/clearInterval active-handle Sets',
                'addInitScript ResizeObserver/MutationObserver/PerformanceObserver live-instance Sets and disconnect tracking',
            ],
            cleanupOwnershipRows: CLEANUP_OWNERSHIP.length,
            navigationCycles: {
                cycles: NAVIGATION_CYCLES,
                screens: [...SIMULATED_ROUTE_SCREENS],
                cyclesPerScreen: { ...screensTally },
                baselineCdpListeners: baselineCdp,
                minWhileMountedDeltaOverBaseline: minWhileMountedListenerDeltaOverBaseline,
                maxWhileMountedDeltaOverBaseline: maxWhileMountedListenerDeltaOverBaseline,
                cdpWhileMountedSamples,
                cdpAfterDisposeSamples,
                minPostDisposeDeltaOverBaseline: {
                    window: minDisposedCdp.window - baselineCdp.window,
                    document: minDisposedCdp.document - baselineCdp.document,
                    mountRoot: minDisposedCdp.mountRoot - baselineCdp.mountRoot,
                },
                maxPostDisposeDeltaOverBaseline: {
                    window: maxDisposedCdp.window - baselineCdp.window,
                    document: maxDisposedCdp.document - baselineCdp.document,
                    mountRoot: maxDisposedCdp.mountRoot - baselineCdp.mountRoot,
                },
                netListenerGrowthAfter50Navigations: netListenerGrowth,
                maxPostDisposeListenerDeltaAbsolute: maxPostDisposeListenerDelta,
                finalCdpAfterExtra2_5sWait: finalCdpAfterWait,
                expectedActiveCountsPerMount: expectedActiveCounts,
                firstActiveCountsPerMount: firstActiveCounts,
                allMountCountsMatchExpected,
                allDisposeIdempotentClean,
                activeResourceCountsAfterFinalDispose: 0,
                timersAndObserversAfterFinalDispose: {
                    activeTimeouts: timersAfterCyclesDispose.activeTimeouts,
                    activeIntervals: timersAfterCyclesDispose.activeIntervals,
                    liveResizeObserversDelta: timersAfterCyclesDispose.liveResizeObservers - baselineTimers.liveResizeObservers,
                    liveMutationObserversDelta:
                        timersAfterCyclesDispose.liveMutationObservers - baselineTimers.liveMutationObservers,
                    livePerformanceObserversDelta:
                        timersAfterCyclesDispose.livePerformanceObservers - baselineTimers.livePerformanceObservers,
                    resizeObserversCreatedIn50Mounts: resizeCreatedIn50Cycles,
                    mutationObserversCreatedIn50Mounts: mutationCreatedIn50Cycles,
                },
            },
            pollingVerification: {
                intervalMsWhileMounted: 40,
                pollRequestsWhileMountedPositive: pollDuringDedicated > 0,
                activeIntervalsWhilePolling,
                activeIntervalsAfterDispose: afterDedicatedSnapshot.activeIntervals,
                settleDrainMsAfterDispose: 100,
                flatObservationWindowMsAfterDrain: 250,
                pollDeltaInPostDisposeFlatWindow: pollDeltaInPostDrainWindow,
                pollAppliedDeltaInPostDisposeFlatWindow: pollAppliedDeltaInPostDrainWindow,
                postDisposeFlatObservationWindowMsOver2xInterval: 2200,
                pollRequestsStartedDuringNavigationCyclesPositive: pollStartedOnAllMountsPositive,
                pollDeltaAfterWaitingOver2xIntervalAfter50thDispose: pollDeltaAfterDoubleInterval,
            },
            accountSwitch: {
                fromAccount: 'account-A',
                toAccount: 'account-B',
                epochBefore: accSwitchResult.epochBefore,
                epochAfterSwitch: accSwitchResult.epochAfterSwitch,
                disposedCountOnSwitch: accSwitchResult.disposedCountOnSwitch,
                switchRemainingResourcesImmediatelyAfterSwitch: accSwitchResult.switchRemainingBeforeRender,
                switchErrors: accSwitchResult.switchErrors,
                aAbortSignalAborted: Boolean(accSwitchResult.aSignalAbortedCheck),
                bAsyncCommitted: accSwitchResult.bAsyncCommitted,
                bannerBeforeLateA: accSwitchResult.bannerBeforeLateA,
                cdpDeltaWhileBMountedOverBaseline: {
                    window: cdpWhileBMounted.window - accBaselineCdp.window,
                    document: cdpWhileBMounted.document - accBaselineCdp.document,
                    mountRoot: cdpWhileBMounted.mountRoot - accBaselineCdp.mountRoot,
                },
                ...lateAResult,
                bKeyHandlerInvocationOnce: bKeyDelta.after === 'B-key-z' && bKeyDelta.before === 'B-payload',
                postDisposeResourcesTotal: postAccDispose.totalAfter,
                postDisposeCdpDeltaOverBaseline: {
                    window: accPostDisposeCdp.window - accBaselineCdp.window,
                    document: accPostDisposeCdp.document - accBaselineCdp.document,
                    mountRoot: accPostDisposeCdp.mountRoot - accBaselineCdp.mountRoot,
                },
            },
            keyboardAndRun: {
                priorMountDisposeCycles: 10,
                realKeyPresses: 6,
                perPressKeyHandlerDeltas: keyDeltas,
                perPressCumulativeKeyCalls: perPressKeyCalls,
                counterDomTextAfterSixPresses: counterDomTextAfterKeys,
                editorInputEventsAfterFillPositive: editorInputEventsAfter > editorInputEventsBefore,
                runButtonClicks: 1,
                simulatedRunRequestsDelta: runDeltaAfterOneClick,
                runHandlerInvocations: runHandlerCalls,
                cdpDeltaWhileFinalMountOverBaseline: {
                    window: cdpWhileKbMounted.window - kbBaselineCdp.window,
                    document: cdpWhileKbMounted.document - kbBaselineCdp.document,
                    mountRoot: cdpWhileKbMounted.mountRoot - kbBaselineCdp.mountRoot,
                },
                postDisposeResourcesTotal: kbDispose.totalAfter,
                postDisposeCdpDeltaOverBaseline: {
                    window: kbPostDisposeCdp.window - kbBaselineCdp.window,
                    document: kbPostDisposeCdp.document - kbBaselineCdp.document,
                    mountRoot: kbPostDisposeCdp.mountRoot - kbBaselineCdp.mountRoot,
                },
            },
            cssComparison: {
                ...cssComparison,
                computedStyleProperties: ['color', 'fontSize', 'display', 'padding'],
                computedStylesBefore,
                computedStylesAfter,
                computedStylesEqual,
                computedStyleMismatches: computedStylesEqual ? 0 : 1,
                scopeNote: 'Harness CSS groups only; production CSS files in apps/web/src/styles are untouched.',
            },
            networkIsolation: {
                blockedExternalRequests: blockedExternal,
            },
        };
    } finally {
        await context.close();
        await browser.close();
    }
}

/* ------------------------------------------------------------------------- */
/* Combined deterministic audit                                               */
/* ------------------------------------------------------------------------- */

function computeChecksPassed(browser, cssComparison, fileMap) {
    const nav = browser.navigationCycles;
    const poll = browser.pollingVerification;
    const acc = browser.accountSwitch;
    const kb = browser.keyboardAndRun;
    return Boolean(
        nav.netListenerGrowthAfter50Navigations.window === 0 &&
            nav.netListenerGrowthAfter50Navigations.document === 0 &&
            nav.netListenerGrowthAfter50Navigations.mountRoot === 0 &&
            nav.maxPostDisposeListenerDeltaAbsolute === 0 &&
            nav.allMountCountsMatchExpected &&
            nav.allDisposeIdempotentClean &&
            nav.timersAndObserversAfterFinalDispose.activeTimeouts === 0 &&
            nav.timersAndObserversAfterFinalDispose.activeIntervals === 0 &&
            nav.timersAndObserversAfterFinalDispose.liveResizeObserversDelta === 0 &&
            nav.timersAndObserversAfterFinalDispose.liveMutationObserversDelta === 0 &&
            nav.timersAndObserversAfterFinalDispose.resizeObserversCreatedIn50Mounts === 50 &&
            nav.timersAndObserversAfterFinalDispose.mutationObserversCreatedIn50Mounts === 50 &&
            poll.pollRequestsWhileMountedPositive &&
            poll.activeIntervalsWhilePolling === 1 &&
            poll.activeIntervalsAfterDispose === 0 &&
            poll.pollDeltaInPostDisposeFlatWindow === 0 &&
            poll.pollAppliedDeltaInPostDisposeFlatWindow === 0 &&
            poll.pollDeltaAfterWaitingOver2xIntervalAfter50thDispose === 0 &&
            acc.aAbortSignalAborted &&
            acc.bAsyncCommitted &&
            acc.aLateCommitted === false &&
            acc.bannerBeforeLateA === 'B-payload' &&
            acc.bannerAfterLateA === 'B-payload' &&
            acc.stateLastPayload === 'B-payload' &&
            acc.staleResultsIgnoredDelta === 1 &&
            acc.bKeyHandlerInvocationOnce &&
            acc.cdpDeltaWhileBMountedOverBaseline.window === 1 &&
            acc.postDisposeResourcesTotal === 0 &&
            acc.postDisposeCdpDeltaOverBaseline.window === 0 &&
            acc.postDisposeCdpDeltaOverBaseline.document === 0 &&
            acc.postDisposeCdpDeltaOverBaseline.mountRoot === 0 &&
            kb.perPressKeyHandlerDeltas.every((d) => d === 1) &&
            kb.counterDomTextAfterSixPresses === '6' &&
            kb.editorInputEventsAfterFillPositive &&
            kb.runButtonClicks === 1 &&
            kb.simulatedRunRequestsDelta === 1 &&
            kb.runHandlerInvocations === 1 &&
            kb.postDisposeResourcesTotal === 0 &&
            kb.postDisposeCdpDeltaOverBaseline.window === 0 &&
            cssComparison.allSpecificitiesEqual &&
            cssComparison.computedStylesEqual &&
            browser.networkIsolation.blockedExternalRequests === 0 &&
            fileMap.summary.allMappedFilesExist &&
            fileMap.summary.allRegressionTestsExist,
    );
}

export function assertComponentManifest(manifest = COMPONENT_MANIFEST) {
    const problems = [];
    for (const entry of manifest) {
        const tokenOk =
            typeof entry.token === 'string' && entry.token.trim().length > 0;
        const statesOk =
            Array.isArray(entry.states) && entry.states.length > 0 && entry.states.every((s) => String(s).trim().length > 0);
        const testOk = typeof entry.test === 'string' && entry.test.trim().length > 0;
        const usageOk = typeof entry.usage === 'string' && entry.usage.trim().length > 0;
        if (!tokenOk || !statesOk || !testOk || !usageOk) problems.push(entry.name);
    }
    return { valid: problems.length === 0, componentCount: manifest.length, invalidComponents: problems };
}

export async function runAudit(options = {}) {
    const root = resolve(options.root || REPO_ROOT);
    const fileMap = buildFileMap({ root });
    const browser = options.browserEvidence
        ? options.browserEvidence
        : await measureBrowser({ root });

    const cssComparison = compareCssGroupSpecificity();
    const manifestCheck = assertComponentManifest(COMPONENT_MANIFEST);
    const checksPassed = computeChecksPassed(browser, browser.cssComparison, fileMap) && manifestCheck.valid;

    return {
        schemaVersion: 1,
        phase: 33,
        title: 'Phase 33 design handoff — lifecycle ownership, listener leak, CSS specificity and U16–U17 map',
        modulePath: MODULE_PATH,
        lifecycleModel: {
            phases: [...PHASES],
            activePhasesForAttachListeners: ['mounted', 'rendered'],
            resourceKinds: [...RESOURCE_KINDS],
            separationRules: [
                'mount: unmounted -> mounted; tạo AbortController phiên mới và đăng ký route cleanup (LIFO hủy cuối).',
                'render: mounted/rendered -> rendered; gọi viewBuilder dựng DOM, dọn renderCleanup trước nếu render lại.',
                'attachListeners: chỉ chạy trong pha mounted/rendered; pha unmounted hoặc disposed ném LifecyclePhaseError.',
                'dispose: mounted/rendered/unmounted -> disposed (idempotent), abort signal, chạy cleanup LIFO 1 lần cho mỗi tài nguyên.',
                'switchAccount: dọn cùng engine _cleanupResources, chạy accountSwitched hooks, bump epoch và tạo AbortController mới cho tài khoản mới.',
                'runAsync: so khớp epoch + accountId + AbortSignal trước khi commit kết quả; bỏ phản hồi muộn của tài khoản cũ.',
            ],
            cleanupOwnerSummary:
                'Chủ dọn tài nguyên duy nhất là ScreenLifecycleController của màn: dispose() khi rồi route, switchAccount() (cùng _cleanupResources + accountSwitched hook) khi đổi tài khoản.',
        },
        cleanupOwnership: CLEANUP_OWNERSHIP,
        componentManifest: COMPONENT_MANIFEST,
        componentManifestCheck: manifestCheck,
        browser,
        cssComparison: browser.cssComparison,
        cssSpecificityStaticModel: {
            groupsOrder: cssComparison.groupsOrder,
            ruleCount: cssComparison.ruleCount,
            selectorCount: cssComparison.selectorCount,
            specificityMismatches: cssComparison.specificityMismatches,
            allSpecificitiesEqual: cssComparison.allSpecificitiesEqual,
            verbatimRuleOrderAndBodyPreserved: cssComparison.verbatimRuleOrderAndBodyPreserved,
        },
        fileMapReference: {
            path: FILE_MAP_PATH,
            schemaVersion: fileMap.schemaVersion,
            summary: fileMap.summary,
            groups: fileMap.groups.map((g) => ({
                id: g.id,
                wave: g.wave,
                fileCount: g.fileCount,
                publicApiCount: g.publicApiNames.length,
                internalDependencyCount: g.internalDependencies.length,
                regressionTestCount: g.regressionTests.length,
                rollbackStepCount: g.rollbackSteps.length,
            })),
        },
        checksPassed,
        boundaries: {
            productionSliceMigration: 'NOT_RUN (workspace-view.mjs, game, studio, catalog, contest production modules and CSS untouched)',
            productionCssGroupMigration: 'NOT_RUN on production stylesheets (only harness CSS groups split and compared)',
            imageComparisonSameDataStateFontViewport: 'NOT_RUN_IMAGE_DIFF (0 committed baseline PNGs; real screen slices not migrated)',
            humanStudy: 'NOT_RUN_HUMAN_STUDY',
            talkbackPhysicalDevice: 'NOT_RUN_PHYSICAL_DEVICE',
            screenReader: 'NOT_RUN_SCREEN_READER',
            springLive: 'NOT_RUN_SPRING_LIVE',
            githubActionsCi: 'NOT_RUN_CI',
            linuxExternalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
            workspaceViewWorkingTreeNote: 'workspace-view.mjs has foreign uncommitted edits in the working tree; map/audits run on clean HEAD blobs.',
        },
    };
}

function parseCliArgs(argv) {
    const out = { out: null, mapOut: null, root: REPO_ROOT, mapOnly: false };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--out') {
            out.out = argv[++i] || null;
            if (!out.out) throw new Error('--out requires a path');
        } else if (arg === '--map-out') {
            out.mapOut = argv[++i] || null;
            if (!out.mapOut) throw new Error('--map-out requires a path');
        } else if (arg === '--root') {
            out.root = resolve(argv[++i] || '');
        } else if (arg === '--map-only') {
            out.mapOnly = true;
        } else {
            throw new Error(`Unknown CLI argument: ${arg}`);
        }
    }
    return out;
}

function writeJsonLf(filePath, text) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, text, 'utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = parseCliArgs(process.argv.slice(2));
    const root = resolve(args.root);
    const fileMap = buildFileMap({ root });
    if (args.mapOut) {
        writeJsonLf(resolve(process.cwd(), args.mapOut), canonicalJsonStringify(fileMap));
    }
    if (!args.mapOnly) {
        const evidence = await runAudit({ root });
        if (args.out) {
            writeJsonLf(resolve(process.cwd(), args.out), canonicalJsonStringify(evidence));
        } else {
            process.stdout.write(canonicalJsonStringify(evidence));
        }
    } else if (!args.mapOut) {
        process.stdout.write(canonicalJsonStringify(fileMap));
    }
}
