// Source contract for the catalog table: mobile rows stack below 740px while the
// desktop five-column template keeps its exact widths. A browser audit measured
// a ~130px title column and cramped rows at 390px because the desktop template
// leaked into the phone viewport.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const catalogCss = readFileSync(
    new URL('../../apps/web/src/styles/design-system/components/catalog.css', import.meta.url),
    'utf8',
);
const catalogView = readFileSync(new URL('../../apps/web/src/features/catalog/catalog-view.mjs', import.meta.url), 'utf8');

/** Extract every @media (max-width: <n>px) block body by brace matching. */
function mediaBlocks(source, maxWidth) {
    const blocks = [];
    const needle = `@media (max-width: ${maxWidth}px)`;
    let index = source.indexOf(needle);
    while (index !== -1) {
        let depth = 0;
        let start = index;
        while (start < source.length && source[start] !== '{') start += 1;
        for (let i = start; i < source.length; i += 1) {
            if (source[i] === '{') depth += 1;
            else if (source[i] === '}') {
                depth -= 1;
                if (depth === 0) {
                    blocks.push(source.slice(start + 1, i));
                    break;
                }
            }
        }
        index = source.indexOf(needle, index + needle.length);
    }
    return blocks;
}

const mobileBlocks = mediaBlocks(catalogCss, 740);

/** Collapse a CSS declaration block into one line so assertions read one rule. */
function rule(block, selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = block.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    return match ? match[1].replace(/\s+/g, ' ').trim() : null;
}

test('mobile catalog rows stack instead of squeezing the desktop template', () => {
    assert.ok(mobileBlocks.length > 0, 'catalog.css keeps 740px media blocks');
    const stackBlock = mobileBlocks.find((block) => {
        const row = rule(block, '.cn-app .cn-catalog .cn-table tbody tr');
        return row !== null && row.includes('display: grid');
    });
    assert.ok(stackBlock, 'a 740px block turns catalog rows into a grid stack');

    const row = rule(stackBlock, '.cn-app .cn-catalog .cn-table tbody tr');
    assert.match(row, /grid-template-columns:\s*auto minmax\(0, 1fr\)/);

    const titleCell = rule(stackBlock, '.cn-app .cn-catalog .cn-table td:nth-child(2)');
    assert.ok(titleCell, 'the title cell is placed explicitly');
    assert.match(titleCell, /grid-area:\s*1 \/ 1 \/ 2 \/ -1/, 'the title owns its own full-width line');

    const metaCell = rule(stackBlock, '.cn-app .cn-catalog .cn-table td:nth-child(3)');
    assert.ok(metaCell, 'difficulty joins the metadata line');
    assert.match(metaCell, /grid-area:\s*2 \/ 2/);

    const blankHeader = rule(stackBlock, '.cn-app .cn-catalog .cn-table thead th:nth-child(1)');
    assert.ok(blankHeader, 'the empty leading header cell is dropped');
    assert.match(blankHeader, /display:\s*none/);

    // The mobile block stays token-driven: no raw hex colours and no outline reset.
    assert.doesNotMatch(stackBlock, /#[0-9a-fA-F]{3,8}\b/, 'mobile rules use design tokens, not hex colours');
    assert.doesNotMatch(stackBlock, /outline:\s*none/);
});

test('desktop catalog column template is untouched', () => {
    // Desktop keeps only two fixed columns; the title, difficulty and mode
    // columns stay auto so the table template itself is never restated here.
    assert.match(
        catalogCss,
        /\.cn-app \.cn-catalog \.cn-table th:nth-child\(1\),\s*\.cn-app \.cn-catalog \.cn-table td:nth-child\(1\) \{\s*width: 40px;/,
        'progress column keeps 40px',
    );
    assert.match(
        catalogCss,
        /\.cn-app \.cn-catalog \.cn-table th:nth-child\(5\),\s*\.cn-app \.cn-catalog \.cn-table td:nth-child\(5\) \{\s*width: 44px;/,
        'bookmark column keeps 44px',
    );
    assert.match(
        catalogCss,
        /\.cn-app \.cn-table th,\s*\.cn-app \.cn-table thead th \{\s*width: auto;/,
        'desktop header columns stay auto',
    );
    // Stacking is confined to the 740px mobile blocks: no grid placement reaches desktop.
    for (const block of mediaBlocks(catalogCss, 561)) {
        assert.doesNotMatch(block, /grid-area:/, 'grid placement stays out of wider breakpoints');
    }
    const desktopCss = mobileBlocks.reduce((source, block) => source.replace(block, ''), catalogCss);
    assert.doesNotMatch(desktopCss, /\.cn-app \.cn-catalog \.cn-table tbody tr \{\s*display: grid;/);
});

test('mobile bookmark control keeps its accessible name in a title-row mount', () => {
    assert.match(catalogView, /class: `cn-row-bookmark\$\{extraClass/, 'both bookmark buttons share one factory');
    assert.match(catalogView, /makeBookmarkButton\('cn-row-bookmark-mobile'\)/, 'the mobile bookmark is rendered inline');
    assert.match(catalogView, /'aria-label': bookmarkLabel/, 'the bookmark button keeps an aria-label');
});
