import { el, showTable } from '../../core/ui/dom.mjs';
import { t, getLocale } from '../../core/i18n/i18n.mjs';
import { buildTopicSelectGroups, groupProblemsByTopic } from '../../domain/catalog-topics.mjs';

/**
 * 28Tech-OJ-style Topic dropdown renderer and grouped-by-topic accordion view.
 * Kept modular alongside catalog-view.mjs so catalog-view stays concise (< 600 LOC).
 */

export function populateTopicSelect(selectEl, allItems, activeTrack, selectedTopicId) {
    const locale = getLocale();
    const { totalCount, groups, uncategorized } = buildTopicSelectGroups(allItems, activeTrack, locale);
    const nodes = [
        el('option', {
            value: '',
            text: totalCount > 0
                ? `${t('Tất cả chủ đề', 'All topics')} (${totalCount})`
                : t('Tất cả chủ đề', 'All topics'),
        }),
    ];

    if (groups.length === 1) {
        for (const opt of groups[0].options) {
            nodes.push(el('option', { value: opt.id, text: `${opt.label} (${opt.count})` }));
        }
    } else {
        for (const grp of groups) {
            nodes.push(
                el(
                    'optgroup',
                    { label: grp.label },
                    grp.options.map((opt) =>
                        el('option', { value: opt.id, text: `${opt.label} (${opt.count})` }),
                    ),
                ),
            );
        }
    }

    if (uncategorized) {
        nodes.push(
            el('option', {
                value: uncategorized.id,
                text: `${uncategorized.label} (${uncategorized.count})`,
            }),
        );
    }

    selectEl.replaceChildren(...nodes);
    const validIds = new Set(nodes.flatMap((n) => (
        n.tagName === 'OPTGROUP'
            ? [...n.children].map((c) => c.value)
            : [n.value]
    )));
    selectEl.value = validIds.has(selectedTopicId) ? selectedTopicId : '';
    return selectEl.value;
}

export function renderGroupedTopicsView({
    items,
    activeTrack,
    buildRow,
    onSelectTopic,
}) {
    const locale = getLocale();
    const groups = groupProblemsByTopic(items, activeTrack, locale);
    const showTrackTag = !activeTrack;

    return el(
        'div',
        { class: 'cn-topic-groups', 'data-view': 'grouped' },
        groups.map((group) => {
            const tableWrap = showTable(
                ['', t('Bài tập', 'Problem'), t('Độ khó', 'Difficulty'), t('Dạng', 'Mode'), ''],
                group.items.map((p) => buildRow(p)),
                [3, 4],
            );
            const filterBtn = el('button', {
                type: 'button',
                class: 'cn-topic-filter-link',
                text: t('Chỉ xem chủ đề này', 'Focus topic'),
                onclick: (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onSelectTopic?.(group.id);
                },
            });
            return el('details', { class: 'cn-topic-group', open: true, 'data-topic-id': group.id }, [
                el('summary', { class: 'cn-topic-group-head' }, [
                    el('div', { class: 'cn-topic-group-title' }, [
                        el('strong', { text: group.label }),
                        showTrackTag && group.trackLabel
                            ? el('span', { class: 'cn-topic-group-track', text: group.trackLabel })
                            : null,
                    ]),
                    el('div', { class: 'cn-topic-group-meta' }, [
                        el('span', {
                            class: 'cn-topic-group-count',
                            text: `${group.solvedCount}/${group.totalCount} ${t('bài', 'solved')}`,
                        }),
                        filterBtn,
                    ]),
                ]),
                tableWrap,
            ]);
        }),
    );
}
