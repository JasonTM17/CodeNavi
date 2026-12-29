import { el } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { SYSDESIGN_CATALOG, CATEGORY_META } from '../../domain/sysdesign/catalog.mjs';
import { componentIconSvg } from './node-shapes.mjs';

function compactCap(rps) {
    const n = Number(rps) || 0;
    if (n <= 0) return '';
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k RPS`;
    return `${Math.round(n)} RPS`;
}

const CAT_SHORT = Object.freeze({
    edge: { vi: 'Biên', en: 'Edge' },
    compute: { vi: 'Compute', en: 'Compute' },
    cache_queue: { vi: 'Cache', en: 'Cache' },
    database: { vi: 'DB', en: 'DB' },
    ai: { vi: 'AI', en: 'AI' },
});

function renderPaletteItem(comp, allowed, t, addNode, gameLayout = false) {
    const cost = comp.tiers.t1_starter.monthlyCostUsd;
    const cap = compactCap(comp.tiers.t1_starter.capacityRps);
    const name = t(comp.viTitle, comp.title);
    const desc = comp.description ? t(comp.description.vi, comp.description.en) : '';
    const specText = [cap, cost > 0 ? `$${cost}/mo` : t('Miễn phí', 'Free')].filter(Boolean).join(' · ');
    const priceText = cost > 0 ? t(`từ $${cost}/tháng`, `From $${cost}/mo`) : t('Miễn phí', 'Free');
    const copyChildren = gameLayout
        ? [
              el('span', { class: 'cn-sd-comp-name', text: name }),
              el('span', { class: 'cn-sd-comp-meta' }, [
                  el('span', { class: 'cn-sd-comp-price', text: priceText }),
                  cap ? el('span', { class: 'cn-sd-comp-spec', text: ` · ${cap}` }) : null,
              ].filter(Boolean)),
          ]
        : [
              el('span', { class: 'cn-sd-comp-name', text: name }),
              el('small', { class: 'cn-sd-comp-spec', text: specText }),
          ];
    return el('button', {
        type: 'button',
        class: `cn-sd-comp-btn${allowed ? '' : ' disabled'}`,
        disabled: !allowed,
        ...(allowed ? { draggable: 'true' } : {}),
        title: allowed
            ? `${name}${desc ? ` — ${desc}` : ''} ($${cost}/mo)`
            : t('Không dùng trong kịch bản này', 'Not enabled in this scenario'),
        'data-component': comp.type,
        'data-category': comp.category,
        'data-search': `${name} ${comp.title} ${comp.type}`.toLowerCase(),
        onclick: () => addNode(comp.type),
        ...(allowed
            ? {
                  ondragstart: (ev) => {
                      ev.dataTransfer?.setData('application/x-codenavi-component', comp.type);
                      ev.dataTransfer?.setData('text/plain', comp.type);
                      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copy';
                      ev.currentTarget?.classList?.add('is-dragging');
                  },
                  ondragend: (ev) => {
                      ev.currentTarget?.classList?.remove('is-dragging');
                  },
              }
            : {}),
    }, [
        el('span', { class: `cn-sd-comp-icon is-${comp.category}`, 'aria-hidden': 'true' }, [
            componentIconSvg(comp.type, gameLayout ? 20 : 14),
        ]),
        el('span', { class: 'cn-sd-comp-copy' }, copyChildren),
    ]);
}

/** Searchable & category-filterable component palette with crisp vector SVG icons. */
export function createSysDesignPalette({ t, allowedSet, addNode, gameLayout = false, collapsible = false }) {
    const paletteSection = el('div', {
        class: `cn-sd-palette${collapsible ? ' is-collapsible' : ''}`,
        role: 'region',
        'aria-label': t('Bảng linh kiện', 'Component palette'),
    });

    let collapsed = false;
    const collapseBtn = collapsible
        ? el('button', {
              type: 'button',
              class: 'cn-sd-palette-toggle',
              'aria-expanded': 'true',
              'data-action': 'toggle-palette',
              text: t('Thu gọn', 'Collapse'),
              onclick: () => {
                  collapsed = !collapsed;
                  paletteSection.classList.toggle('is-collapsed', collapsed);
                  collapseBtn.setAttribute('aria-expanded', String(!collapsed));
                  collapseBtn.textContent = collapsed ? t('Mở rộng', 'Expand') : t('Thu gọn', 'Collapse');
              },
          })
        : null;

    const header = el('div', { class: 'cn-sd-palette-head' }, [
        el('strong', { text: t('Linh kiện', 'Components') }),
        el('span', { class: 'cn-sd-palette-hint', text: t('Kéo thả / nhấp', 'Drag or click') }),
        collapseBtn,
    ].filter(Boolean));

    let query = '';
    let activeCat = 'all';

    const searchInput = el('input', {
        type: 'search',
        class: 'cn-sd-palette-search',
        placeholder: t('Tìm thành phần…', 'Search components…'),
        'aria-label': t('Tìm linh kiện', 'Search components'),
        oninput: (ev) => {
            query = String(ev.target.value || '').trim().toLowerCase();
            applyFilter();
        },
    });
    const searchField = gameLayout
        ? el('div', { class: 'cn-sd-palette-search-wrap' }, [
              icon('search', { size: 15 }),
              searchInput,
          ])
        : searchInput;

    const enabledCats = CATEGORY_META.filter((cat) =>
        SYSDESIGN_CATALOG.some((c) => c.category === cat.id && allowedSet.has(c.type)),
    );

    const catButtons = [
        { id: 'all', label: t('Tất cả', 'All') },
        ...enabledCats.map((cat) => ({
            id: cat.id,
            label: t(CAT_SHORT[cat.id]?.vi || cat.vi, CAT_SHORT[cat.id]?.en || cat.en),
        })),
    ].map((tab) =>
        el('button', {
            type: 'button',
            class: `cn-sd-cat-pill${tab.id === 'all' ? ' active' : ''}`,
            'data-palette-cat': tab.id,
            'aria-pressed': String(tab.id === 'all'),
            text: tab.label,
            onclick: () => {
                activeCat = tab.id;
                for (const b of catButtons) {
                    const isActive = b.getAttribute('data-palette-cat') === activeCat;
                    b.classList.toggle('active', isActive);
                    b.setAttribute('aria-pressed', String(isActive));
                }
                applyFilter();
            },
        }),
    );

    const catRow = el('div', {
        class: 'cn-sd-palette-cats',
        role: 'group',
        'aria-label': t('Lọc nhóm linh kiện', 'Filter component category'),
    }, catButtons);

    const groupsWrap = el('div', { class: 'cn-sd-palette-groups' });
    const groupNodes = [];
    const lockedItems = [];

    for (const cat of CATEGORY_META) {
        const items = SYSDESIGN_CATALOG.filter((c) => c.category === cat.id);
        const enabled = items.filter((c) => allowedSet.has(c.type));
        for (const comp of items) {
            if (!allowedSet.has(comp.type)) lockedItems.push(comp);
        }
        if (!enabled.length) continue;
        const buttons = enabled.map((comp) => renderPaletteItem(comp, true, t, addNode, gameLayout));
        const group = el('div', { class: 'cn-sd-palette-group', 'data-group-cat': cat.id }, [
            el('span', { class: 'cn-sd-palette-label', text: t(cat.vi, cat.en) }),
            el('div', { class: 'cn-sd-palette-items' }, buttons),
        ]);
        groupNodes.push({ catId: cat.id, group, buttons });
        groupsWrap.append(group);
    }

    const emptyNotice = el('p', {
        class: 'cn-sd-palette-empty',
        hidden: true,
        text: t('Không tìm thấy linh kiện phù hợp.', 'No matching components.'),
    });

    function applyFilter() {
        let totalVisible = 0;
        for (const entry of groupNodes) {
            const catMatch = activeCat === 'all' || activeCat === entry.catId;
            let groupVisible = 0;
            for (const btn of entry.buttons) {
                const hay = btn.getAttribute('data-search') || '';
                const show = catMatch && (!query || hay.includes(query));
                btn.hidden = !show;
                if (show) groupVisible += 1;
            }
            entry.group.hidden = groupVisible === 0;
            totalVisible += groupVisible;
        }
        emptyNotice.hidden = totalVisible > 0;
    }

    paletteSection.append(header, searchField, catRow, groupsWrap, emptyNotice);

    if (lockedItems.length > 0) {
        paletteSection.append(
            el('details', { class: 'cn-sd-palette-locked' }, [
                el('summary', {
                    text: t(`Chưa mở ở màn này (${lockedItems.length})`, `Locked in this level (${lockedItems.length})`),
                }),
                el('div', { class: 'cn-sd-palette-locked-list' }, lockedItems.map((comp) =>
                    renderPaletteItem(comp, false, t, addNode, gameLayout),
                )),
            ]),
        );
    }
    return paletteSection;
}
