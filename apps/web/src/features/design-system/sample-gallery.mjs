/**
 * U7.2 internal Design System sample page.
 *
 * Mounts every component family the shipped product actually uses, in every
 * state the plan names, using the real DOM builders and real CSS classes. This
 * is a deliberately standalone page (`apps/web/design-system.html`) so it can
 * ship without touching the owner's in-progress router/feature files.
 *
 * States are demonstrated, not re-implemented: hover/active/focus come from the
 * real component CSS; the gallery only gives each state a visible slot.
 */
import {
    el,
    button,
    select,
    empty,
    showTable,
    tags,
    difficulty,
    verdictBadge,
    toast,
    pagination,
} from '../../core/ui/dom.mjs';
import { createFocusTrap, setBackgroundInert, lockBackgroundScroll, tooltip } from '../../core/ui/overlay.mjs';

export const SAMPLE_STATES = Object.freeze([
    'default',
    'hover',
    'focus',
    'active',
    'selected',
    'disabled',
    'loading',
    'empty',
    'error',
    'offline',
    'success',
    'long-data',
]);

export const SAMPLE_COMPONENTS = Object.freeze([
    'button',
    'input',
    'select',
    'tab',
    'dialog',
    'table',
    'toast',
    'skeleton',
    'tree',
    'panel',
    'verdict',
    'tooltip',
]);

const VI = {
    title: 'Bộ thành phần Design System 2.0',
    intro:
        'Trang mẫu nội bộ dựng từ component thật. Không có màu hardcode; mọi màu lấy từ token sáng/tối. '
        + 'Dùng trang này để duyệt trạng thái, thứ tự lớp phủ, phím Esc và vùng bấm trước khi đổi component.',
    statesLegend: 'Trạng thái bắt buộc',
    componentsLegend: 'Họ component',
    openDialog: 'Mở hộp thoại',
    closeDialog: 'Đóng',
    showSuccess: 'Hiện toast thành công',
    showError: 'Hiện toast lỗi',
    tooltipNote: 'Component tooltip dùng role="tooltip", aria-describedby, hỗ trợ hover, focus và Esc để đóng.',
};

function section(id, title, states, children) {
    return el(
        'section',
        {
            class: 'cn-ds-section',
            'data-component': id,
            'data-states': states.join(' '),
            'aria-labelledby': `ds-${id}-title`,
        },
        [
            el('header', { class: 'cn-ds-section-head' }, [
                el('h2', { id: `ds-${id}-title`, class: 'cn-ds-section-title', text: title }),
                el('p', { class: 'cn-ds-section-states', text: states.join(' · ') }),
            ]),
            el('div', { class: 'cn-ds-grid' }, children),
        ],
    );
}

function field(labelText, input, hint = null) {
    return el('div', { class: 'cn-auth-field cn-ds-field' }, [
        el('label', { class: 'cn-field' }, [el('span', { text: labelText }), input, el('span', { class: 'cn-field-error', text: hint })].filter(Boolean)),
    ]);
}

function stateCard(id, label, node, note = null) {
    return el('div', { class: 'cn-ds-card', 'data-state': id }, [
        el('span', { class: 'cn-ds-state-label', text: label }),
        node,
        note ? el('p', { class: 'cn-ds-note', text: note }) : null,
    ].filter(Boolean));
}

/**
 * Drawer/tree row. The shipped `.cn-drawer-item` is a 3-column grid
 * (marker, title, meta); passing a single child would land it in the 24px
 * marker column and truncate it, so every sample provides all three slots.
 */
function treeItem(marker, title, meta, current = false) {
    return el(
        'div',
        { class: `cn-drawer-item${current ? ' is-current' : ''}`, role: 'treeitem', 'aria-selected': current ? 'true' : 'false' },
        [
            el('span', { class: 'cn-ds-node', 'aria-hidden': 'true', text: marker }),
            el('span', { class: 'cn-drawer-item-title', text: title }),
            el('span', { class: 'cn-ds-meta', text: meta }),
        ],
    );
}

/** The real drawer panel is a 100dvh overlay; embed it in a bounded frame. */
function panelPreview(children) {
    return el('div', { class: 'cn-ds-panel-host' }, [el('div', { class: 'cn-drawer-panel' }, children)]);
}

function openDialog(opener, root) {
    const host = root.querySelector('#cn-ds-overlay') || document.querySelector('#cn-overlay-root') || document.body;
    let trap = null;
    let scrollLock = null;
    let inert = null;
    const close = () => {
        trap?.deactivate?.();
        scrollLock?.restore?.();
        inert?.restore?.();
        panel.remove();
        document.removeEventListener('keydown', onKey, true);
        if (typeof opener?.focus === 'function') opener.focus();
    };
    const onKey = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
    };
    const panel = el('div', { class: 'cn-modal cn-ds-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cn-ds-dialog-title' }, [
        el('div', { class: 'cn-modal-head' }, [
            el('h2', { id: 'cn-ds-dialog-title', class: 'cn-modal-title', text: 'Hộp thoại mẫu' }),
            el('button', { type: 'button', class: 'cn-modal-close', text: '×', 'aria-label': 'Đóng', onclick: close }),
        ]),
        el('div', { class: 'cn-modal-body' }, [
            el('p', { text: 'Tab giữ trong hộp thoại, nền bị inert, Esc đóng và trả focus về nút mở.' }),
            el('div', { class: 'cn-ds-dialog-actions' }, [
                button('Hành động chính', close, true),
                button(VI.closeDialog, close),
            ]),
        ]),
    ]);
    host.append(panel);
    inert = setBackgroundInert();
    scrollLock = lockBackgroundScroll();
    trap = createFocusTrap(panel, { scope: 'document' });
    trap.activate();
    document.addEventListener('keydown', onKey, true);
    panel.querySelector('.cn-modal-close')?.focus();
    return close;
}

/** Mount the gallery into `root` (a document or an element like #ds-gallery). */
export function mountDesignSystemGallery(root = document.querySelector('#ds-gallery')) {
    if (!root) throw new Error('design-system gallery root is missing');
    const doc = root.ownerDocument || root;
    root.replaceChildren();

    const shell = el('section', { id: 'codenavi', class: 'cn-app cn-ds-page' });
    const legend = el('header', { class: 'cn-ds-hero' }, [
        el('h1', { text: VI.title }),
        el('p', { text: VI.intro }),
        el('div', { class: 'cn-ds-legend-block' }, [
            el('h2', { text: VI.statesLegend }),
            el('ul', { class: 'cn-ds-legend', 'aria-label': VI.statesLegend },
                SAMPLE_STATES.map((state) => el('li', { class: 'cn-ds-chip', 'data-legend-state': state, text: state }))),
            el('h2', { text: VI.componentsLegend }),
            el('ul', { class: 'cn-ds-legend', 'aria-label': VI.componentsLegend },
                SAMPLE_COMPONENTS.map((name) => el('li', { class: 'cn-ds-chip', 'data-legend-component': name, text: name }))),
        ]),
        el('div', { class: 'cn-ds-actions' }, [
            el('a', { class: 'cn-button', href: '#ds-button', text: 'Tới button' }),
            el('a', { class: 'cn-button', href: '#ds-table', text: 'Tới bảng' }),
        ]),
    ]);

    const sections = [];
    sections.push(
        section('button', 'Button', ['default', 'hover', 'focus', 'active', 'selected', 'disabled', 'loading'], [
            stateCard('default', 'default', button('Nút thường', () => {})),
            stateCard('default', 'primary', button('Nút chính', () => {}, true)),
            stateCard('hover', 'hover', button('Rê chuột lên đây', () => {}), 'CSS :hover thật của .cn-button'),
            stateCard('focus', 'focus', button('Tab tới đây', () => {}), 'CSS :focus-visible thật'),
            stateCard('active', 'active', button('Nhấn giữ', () => {}), 'CSS :active thật'),
            stateCard('selected', 'selected', button('Đang chọn', () => {}, true), 'aria-pressed mô phỏng trạng thái chọn'),
            stateCard('disabled', 'disabled', Object.assign(button('Bị khóa', () => {}), { disabled: true })),
            stateCard('loading', 'loading', el('button', { type: 'button', class: 'cn-button primary', 'aria-busy': 'true', disabled: true, text: 'Đang chạy…' })),
        ]),
        section('input', 'Input', ['default', 'focus', 'error', 'disabled', 'long-data'], [
            stateCard('default', 'default', field('Tên hiển thị', el('input', { class: 'cn-input', type: 'text', value: 'CodeNavi' }))),
            stateCard('focus', 'focus', field('Focus', el('input', { class: 'cn-input', type: 'text', value: 'Tab vào đây', autofocus: false }))),
            stateCard('error', 'error', field('Email', el('input', { class: 'cn-input', type: 'email', value: 'sai@', 'aria-invalid': 'true' }), 'Địa chỉ chưa hợp lệ')),
            stateCard('disabled', 'disabled', field('Bị khóa', el('input', { class: 'cn-input', type: 'text', value: 'không sửa', disabled: true }))),
            stateCard('long-data', 'long-data', field('Dài', el('input', { class: 'cn-input', type: 'text', value: 'x'.repeat(160) }))),
        ]),
        section('select', 'Select', ['default', 'focus', 'disabled'], [
            stateCard('default', 'default', select([['cpp', 'C++'], ['python', 'Python'], ['java', 'Java']], 'cpp', 'Ngôn ngữ')),
            stateCard('focus', 'focus', select([['vi', 'VI'], ['en', 'EN']], 'vi', 'Ngôn ngữ focus bằng Tab')),
            stateCard('disabled', 'disabled', Object.assign(select([['x', 'Khóa']], 'x', 'Bị khóa'), { disabled: true })),
        ]),
        section('tab', 'Tab', ['default', 'selected', 'disabled'], [
            stateCard('default', 'default', el('div', { class: 'cn-track-tabs', role: 'tablist' }, [
                el('button', { class: 'cn-track-tab active', role: 'tab', 'aria-selected': 'true', type: 'button', text: 'Đang chọn' }),
                el('button', { class: 'cn-track-tab', role: 'tab', 'aria-selected': 'false', type: 'button', text: 'Tab khác' }),
            ])),
            stateCard('selected', 'selected', el('div', { class: 'cn-track-tabs', role: 'tablist' }, [
                el('button', { class: 'cn-track-tab active', role: 'tab', 'aria-selected': 'true', type: 'button', text: 'Tab đang chọn' }),
            ]), 'active = selected; hover/focus lấy từ CSS thật'),
            stateCard('disabled', 'disabled', el('div', { class: 'cn-track-tabs', role: 'tablist' }, [
                el('button', { class: 'cn-track-tab', role: 'tab', 'aria-selected': 'false', type: 'button', text: 'Bị khóa', disabled: true }),
            ])),
        ]),
        section('dialog', 'Dialog', ['default', 'loading'], [
            stateCard('default', 'default', button(VI.openDialog, (event) => openDialog(event.currentTarget, root), true), 'Esc đóng, focus trả về nút này, nền inert'),
            stateCard('loading', 'loading', el('span', { class: 'cn-skeleton cn-skeleton-row', 'aria-label': 'Đang tải hộp thoại' })),
        ]),
        section('table', 'Table', ['default', 'empty', 'loading', 'long-data'], [
            stateCard('default', 'default', showTable(['ID', 'Bài', 'Trạng thái', 'Thời gian'], [
                el('tr', {}, [el('td', { text: '1' }), el('td', { text: 'Tổng kiện hàng' }), el('td', {}, [verdictBadge({ verdict: 'AC' })]), el('td', { text: '12 ms' })]),
                el('tr', {}, [el('td', { text: '2' }), el('td', { text: 'Đoạn mã không lặp' }), el('td', {}, [verdictBadge({ verdict: 'WA' })]), el('td', { text: '40 ms' })]),
            ])),
            stateCard('empty', 'empty', empty('Chưa có dữ liệu', 'Không có lượt nộp nào trong khoảng này.', button('Tải lại', () => {}))),
            stateCard('loading', 'loading', el('div', { class: 'cn-skeleton' }, [
                el('div', { class: 'cn-skeleton-row' }),
                el('div', { class: 'cn-skeleton-row' }),
            ])),
            stateCard('long-data', 'long-data', showTable(['ID', 'Tiêu đề rất dài'], [
                el('tr', {}, [el('td', { text: '99' }), el('td', { class: 'cn-ds-nowrap', text: 'Một tiêu đề rất dài '.repeat(12) })]),
            ]), 'td.nowrap buộc bảng rộng hơn khung; .cn-table-wrap cuộn ngang, không đẩy trang'),
        ]),
        section('toast', 'Toast / Notice', ['success', 'error', 'offline', 'default'], [
            stateCard('success', 'success', button(VI.showSuccess, () => toast('Đã lưu thành công', { kind: 'success' }))),
            stateCard('error', 'error', button(VI.showError, () => toast('Không thể lưu', { kind: 'error' }))),
            stateCard('offline', 'offline', el('div', { class: 'cn-notice error', role: 'alert' }, [
                el('span', { class: 'cn-notice-text', text: 'Mất kết nối — đang dùng dữ liệu đã tải.' }),
            ]), 'notice toàn cục của shell, dựng bằng markup thật'),
            stateCard('default', 'default', el('div', { class: 'cn-notice', role: 'status' }, [
                el('span', { class: 'cn-notice-text', text: 'Thông báo thường.' }),
            ])),
        ]),
        section('skeleton', 'Skeleton', ['loading', 'empty'], [
            stateCard('loading', 'loading', el('div', { class: 'cn-skeleton', 'aria-busy': 'true' }, [
                el('div', { class: 'cn-skeleton-row' }),
                el('div', { class: 'cn-skeleton-row' }),
                el('div', { class: 'cn-skeleton-row' }),
            ])),
            stateCard('empty', 'empty', empty('Đang chờ dữ liệu', 'Skeleton thay cho số 0 giả.')),
        ]),
        section('tree', 'Tree / drawer list', ['default', 'selected', 'long-data'], [
            stateCard('default', 'default', el('div', { class: 'cn-drawer-list', role: 'tree', 'aria-label': 'World' }, [
                treeItem('1', 'World 1 · Nền tảng', '8 màn'),
                treeItem('2', 'World 2 · Hệ thống tải cao', '8 màn'),
                treeItem('3', 'World 3 · Dữ liệu lớn', '8 màn'),
            ]), 'grid 3 cột thật: marker, tiêu đề, meta'),
            stateCard('selected', 'selected', el('div', { class: 'cn-drawer-list', role: 'tree', 'aria-label': 'World đang chọn' }, [
                treeItem('1', 'World 1 · Nền tảng', '8 màn', true),
                treeItem('2', 'World 2 · Hệ thống tải cao', '8 màn'),
            ]), 'is-current + aria-selected'),
            stateCard('long-data', 'long-data', el('div', { class: 'cn-drawer-list', role: 'tree', 'aria-label': 'Tiêu đề dài' }, [
                treeItem('99', 'Màn ' + 'rất dài '.repeat(12), '3 sao'),
            ]), 'tiêu đề dài bị ellipsis, không đẩy cột meta'),
        ]),
        section('panel', 'Panel', ['default', 'loading', 'long-data'], [
            stateCard('default', 'default', panelPreview([
                el('div', { class: 'cn-drawer-head' }, [el('span', { class: 'cn-drawer-title', text: 'Panel mẫu' })]),
                el('div', { class: 'cn-drawer-list' }, [
                    treeItem('1', 'Mục đầu tiên', '12'),
                    treeItem('2', 'Mục thứ hai', '34'),
                ]),
            ]), 'panel thật là overlay 100dvh; ở đây đặt trong khung 320px có kiểm soát'),
            stateCard('loading', 'loading', panelPreview([
                el('div', { class: 'cn-drawer-head' }, [el('span', { class: 'cn-drawer-title', text: 'Đang tải' })]),
                el('div', { class: 'cn-drawer-list' }, [
                    el('div', { class: 'cn-skeleton cn-skeleton-row' }),
                    el('div', { class: 'cn-skeleton cn-skeleton-row' }),
                ]),
            ])),
            stateCard('long-data', 'long-data', panelPreview([
                el('div', { class: 'cn-drawer-head' }, [el('span', { class: 'cn-drawer-title', text: 'Danh sách dài' })]),
                el('div', { class: 'cn-drawer-list' }, Array.from({ length: 14 }, (_, index) =>
                    treeItem(String(index + 1), `Mục ${index + 1}`, `${index + 1}`))),
            ]), 'danh sách dài cuộn trong thân panel, đầu panel đứng yên'),
        ]),
        section('verdict', 'Verdict', ['default', 'loading'], [
            stateCard('default', 'default', el('div', { class: 'cn-ds-verdicts' }, [
                ['AC', 'WA', 'CE', 'TLE', 'MLE', 'RE', 'SE'].map((verdict) => verdictBadge({ verdict })),
            ].flat())),
            stateCard('loading', 'loading', verdictBadge({ lifecycle: 'running' }), 'kết quả chờ — không suy diễn phần trăm'),
            stateCard('default', 'tags + độ khó', el('div', { class: 'cn-ds-tags' }, [tags(['array', 'two-pointers']), difficulty('medium')])),
        ]),
        section('tooltip', 'Tooltip', ['hover', 'focus'], [
            (() => {
                const trigger = button('Rê chuột để xem chú giải', () => {});
                trigger.classList.add('cn-ds-tooltip');
                const card = stateCard('hover', 'hover', trigger, VI.tooltipNote);
                tooltip(trigger, 'Chú giải hiển thị khi rê chuột, giữ hover được và nhấn Esc để đóng.', { portal: card });
                return card;
            })(),
            (() => {
                const trigger = button('Tab vào đây để xem chú giải', () => {});
                trigger.classList.add('cn-ds-tooltip');
                const card = stateCard('focus', 'focus', trigger, 'Focus bàn phím mở tooltip qua aria-describedby; Esc đóng.');
                tooltip(trigger, 'Chú giải hỗ trợ bàn phím và trình đọc màn hình.', { placement: 'bottom', portal: card });
                return card;
            })(),
        ]),
    );

    const footer = el('footer', { class: 'cn-ds-foot' }, [
        el('span', { text: 'Internal sample page · không lộ dữ liệu người học · không có màu hardcode' }),
        pagination({ page: 1, pages: 3, total: 42, onGo: () => {} }),
    ]);

    shell.append(legend, ...sections, footer);
    root.append(shell);
    return { states: SAMPLE_STATES, components: SAMPLE_COMPONENTS, sections };
}

if (typeof document !== 'undefined') {
    const root = document.querySelector('#ds-gallery');
    if (root) mountDesignSystemGallery(root);
}
