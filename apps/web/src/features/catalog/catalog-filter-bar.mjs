/**
 * Catalog active filter chips renderer. Split from ./catalog-view.mjs (P11 / OVL-07).
 */
import { TRACKS, problemTrack } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';
import { t, getLocale, MODE_LABELS, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { getCatalogTopic, topicLabel } from '../../domain/catalog-topics.mjs';

export function renderActiveFilterChips({
    activeFiltersBar,
    activeTrack,
    setActiveTrack,
    selectedTopic,
    setSelectedTopic,
    q,
    searchClearBtn,
    mode,
    setAppliedMode,
    selectedDifficulty,
    setSelectedDifficulty,
    progress,
    runtimeFilter,
    tag,
    savedOnly,
    setSavedOnly,
    query,
    syncMoreFiltersBtn,
    syncQuickDiffPills,
    syncTabs,
    clearAllFilters,
    onReload,
}) {
    const chips = [];
    const addChip = (label, onRemove) => {
        chips.push(
            el('span', { class: 'cn-filter-chip' }, [
                el('span', { text: label }),
                el('button', {
                    type: 'button',
                    text: '✕',
                    'aria-label': t(`Xóa bộ lọc ${label}`, `Remove filter ${label}`),
                    onclick: onRemove,
                }),
            ]),
        );
    };

    if (activeTrack) {
        const trackMeta = TRACKS.find((tr) => tr.id === activeTrack);
        if (trackMeta) {
            addChip(`${t('Mảng', 'Track')}: ${t(trackMeta.vi, trackMeta.en)}`, () => {
                const removed = activeTrack;
                setActiveTrack('');
                if (mode.value && problemTrack(mode.value) === removed) {
                    mode.value = '';
                    setAppliedMode('');
                }
                query.set('page', '1');
                syncTabs();
                onReload();
            });
        }
    }
    if (selectedTopic) {
        const topicMeta = getCatalogTopic(selectedTopic);
        const labelText = topicMeta ? topicLabel(topicMeta, getLocale()) : selectedTopic;
        addChip(`${t('Chủ đề', 'Topic')}: ${labelText}`, () => {
            setSelectedTopic?.('');
            query.set('page', '1');
            onReload();
        });
    }
    if (q.value.trim()) {
        addChip(`${t('Từ khóa', 'Query')}: ${q.value.trim()}`, () => {
            q.value = '';
            searchClearBtn.hidden = true;
            query.set('page', '1');
            onReload();
        });
    }
    if (mode.value) {
        addChip(`${t('Dạng', 'Mode')}: ${MODE_LABELS[mode.value] || mode.value}`, () => {
            const removed = mode.value;
            mode.value = '';
            setAppliedMode('');
            if (activeTrack && problemTrack(removed) === activeTrack) setActiveTrack('');
            query.set('page', '1');
            syncTabs();
            onReload();
        });
    }
    if (selectedDifficulty) {
        const diffMap = { easy: t('Cơ bản', 'Easy'), medium: t('Trung bình', 'Medium'), hard: t('Nâng cao', 'Hard') };
        addChip(`${t('Độ khó', 'Difficulty')}: ${diffMap[selectedDifficulty] || selectedDifficulty}`, () => {
            setSelectedDifficulty('');
            query.set('page', '1');
            onReload();
        });
    }
    if (progress.value) {
        const progMap = { unattempted: t('Chưa làm', 'Not started'), attempted: t('Đã thử', 'Attempted'), solved: t('Đã giải', 'Solved') };
        addChip(`${t('Tiến độ', 'Progress')}: ${progMap[progress.value] || progress.value}`, () => {
            progress.value = '';
            query.set('page', '1');
            onReload();
        });
    }
    if (runtimeFilter.value) {
        addChip(`${t('Môi trường', 'Runtime')}: ${RUNTIME_LABELS[runtimeFilter.value] || runtimeFilter.value}`, () => {
            runtimeFilter.value = '';
            syncMoreFiltersBtn();
            query.set('page', '1');
            onReload();
        });
    }
    if (tag.value.trim()) {
        addChip(`#${tag.value.trim()}`, () => {
            tag.value = '';
            syncMoreFiltersBtn();
            query.set('page', '1');
            onReload();
        });
    }
    if (savedOnly) {
        addChip(t('Đã lưu', 'Saved'), () => {
            setSavedOnly(false);
            syncQuickDiffPills();
            query.set('page', '1');
            onReload();
        });
    }

    activeFiltersBar.hidden = chips.length === 0;
    if (!chips.length) {
        activeFiltersBar.replaceChildren();
        return;
    }
    chips.push(el('button', { type: 'button', class: 'cn-button small ghost', text: t('Xóa tất cả', 'Clear all'), onclick: clearAllFilters }));
    activeFiltersBar.replaceChildren(...chips);
}
