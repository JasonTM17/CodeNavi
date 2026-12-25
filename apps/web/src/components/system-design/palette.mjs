import { el } from '../../core/ui/dom.mjs';
import { SYSDESIGN_CATALOG, CATEGORY_META } from '../../domain/sysdesign/catalog.mjs';

/** Component palette rendering; topology changes remain owned by the workbench. */
export function createSysDesignPalette({ t, allowedSet, addNode }) {
    const paletteSection = el('div', { class: 'cn-sd-palette', role: 'region', 'aria-label': t('Bảng linh kiện', 'Component palette') });
    for (const cat of CATEGORY_META) {
        const items = SYSDESIGN_CATALOG.filter((c) => c.category === cat.id);
        const group = el('div', { class: 'cn-sd-palette-group' }, [
            el('span', { class: 'cn-sd-palette-label', text: t(cat.vi, cat.en) }),
            el('div', { class: 'cn-sd-palette-items' }, items.map((comp) => {
                const allowed = allowedSet.has(comp.type);
                const cost = comp.tiers.t1_starter.monthlyCostUsd;
                const name = t(comp.viTitle, comp.title);
                const desc = comp.description ? t(comp.description.vi, comp.description.en) : '';
                return el('button', {
                    type: 'button',
                    class: `cn-sd-comp-btn${allowed ? '' : ' disabled'}`,
                    disabled: !allowed,
                    title: allowed
                        ? `${name}${desc ? ` — ${desc}` : ''} ($${cost}/mo)`
                        : t('Không dùng trong kịch bản này', 'Not enabled in this scenario'),
                    'data-component': comp.type,
                    'data-category': comp.category,
                    onclick: () => addNode(comp.type),
                }, [
                    el('span', { text: comp.icon, 'aria-hidden': 'true' }),
                    el('span', { text: name }),
                    el('small', { text: cost > 0 ? `$${cost}` : t('Miễn phí', 'Free') }),
                ]);
            })),
        ]);
        paletteSection.append(group);
    }
    return paletteSection;
}
