import { stringifyJson } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';

/**
 * Reusable structured SQL schema & sample renderer.
 * Parses CREATE TABLE / INSERT DDL strings and CodeNavi typed SQL result
 * envelopes ({ columns, rows }) into crisp HTML tables with collapsible raw DDL.
 * Pure helpers contain zero DOM dependencies so other features (e.g. Game) can
 * reuse or lift this module cleanly.
 */

const SQL_TABLE_CONSTRAINTS = /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i;

function splitTopLevelCommas(text) {
    const parts = [];
    let current = '';
    let depth = 0;
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quote) {
            current += ch;
            if (ch === '\\' && quote === "'" && i + 1 < text.length) {
                current += text[i + 1];
                i += 1;
            } else if (ch === quote) {
                if (text[i + 1] === quote) {
                    current += quote;
                    i += 1;
                } else {
                    quote = null;
                }
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) {
            if (current.trim()) parts.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
}

function unquoteIdentifier(raw) {
    return String(raw || '').trim().replace(/^[`"]|[`"]$/g, '');
}

function splitStatements(raw) {
    if (Array.isArray(raw)) {
        return raw.flatMap((entry) => splitStatements(String(entry ?? '')));
    }
    const text = String(raw ?? '').trim();
    if (!text) return [];
    const statements = [];
    let current = '';
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quote) {
            current += ch;
            if (ch === '\\' && quote === "'" && i + 1 < text.length) {
                current += text[i + 1];
                i += 1;
            } else if (ch === quote) {
                if (text[i + 1] === quote) {
                    current += quote;
                    i += 1;
                } else {
                    quote = null;
                }
            }
            continue;
        }
        if (ch === "'" || ch === '"') {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === ';') {
            if (current.trim()) statements.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim()) statements.push(current.trim());
    return statements;
}

/** Parse one or more CREATE TABLE statements into structured column lists. */
export function parseCreateTableStatements(schemaInput) {
    const tables = [];
    for (const stmt of splitStatements(schemaInput)) {
        const headerMatch = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s*\(([\s\S]*)\)$/i.exec(stmt);
        if (!headerMatch) continue;
        const tableName = unquoteIdentifier(headerMatch[1]);
        const body = headerMatch[2];
        const defs = splitTopLevelCommas(body);
        const columns = [];
        const tableConstraints = [];
        for (const def of defs) {
            const trimmed = def.trim();
            if (!trimmed) continue;
            if (SQL_TABLE_CONSTRAINTS.test(trimmed)) {
                tableConstraints.push(trimmed);
                continue;
            }
            const colMatch = /^([`"]?[\w$]+[`"]?)\s+(\S+(?:\s*\([^)]*\))?)(?:\s+([\s\S]*))?$/.exec(trimmed);
            if (!colMatch) {
                tableConstraints.push(trimmed);
                continue;
            }
            columns.push({
                name: unquoteIdentifier(colMatch[1]),
                type: colMatch[2].replace(/\s+/g, ' ').trim(),
                constraints: (colMatch[3] || '').replace(/\s+/g, ' ').trim(),
            });
        }
        tables.push({ tableName, columns, tableConstraints, rawSql: stmt });
    }
    return tables;
}

/** Pretty-format CREATE TABLE DDL lines for readable inspection/copying. */
export function formatSqlDdlPretty(schemaInput) {
    const stmts = splitStatements(schemaInput);
    if (!stmts.length) return String(schemaInput ?? '').trim();
    return stmts
        .map((stmt) => {
            const match = /^(CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[^\s(]+)\s*\(([\s\S]*)\)$/i.exec(stmt);
            if (!match) return `${stmt};`;
            const defs = splitTopLevelCommas(match[2]);
            if (defs.length <= 1) return `${stmt};`;
            return `${match[1]} (\n${defs.map((d) => `  ${d.trim()}`).join(',\n')}\n);`;
        })
        .join('\n\n');
}

function parseSqlLiteralToken(token) {
    const trimmed = String(token ?? '').trim();
    if (/^NULL$/i.test(trimmed)) return { text: 'NULL', isNull: true };
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        const inner = trimmed.slice(1, -1).replace(/''/g, "'").replace(/\\'/g, "'");
        return { text: inner, isNull: false };
    }
    return { text: trimmed, isNull: false };
}

function parseValueTuples(valuesBody) {
    const tuples = [];
    let i = 0;
    while (i < valuesBody.length) {
        while (i < valuesBody.length && valuesBody[i] !== '(') i += 1;
        if (i >= valuesBody.length) break;
        i += 1;
        let depth = 1;
        let quote = null;
        let start = i;
        while (i < valuesBody.length && depth > 0) {
            const ch = valuesBody[i];
            if (quote) {
                if (ch === '\\' && quote === "'" && i + 1 < valuesBody.length) {
                    i += 2;
                    continue;
                }
                if (ch === quote) {
                    if (valuesBody[i + 1] === quote) {
                        i += 2;
                        continue;
                    }
                    quote = null;
                }
                i += 1;
                continue;
            }
            if (ch === "'" || ch === '"') quote = ch;
            else if (ch === '(') depth += 1;
            else if (ch === ')') depth -= 1;
            if (depth > 0) i += 1;
        }
        const tupleInner = valuesBody.slice(start, i);
        tuples.push(splitTopLevelCommas(tupleInner).map(parseSqlLiteralToken));
        i += 1;
    }
    return tuples;
}

/** Parse INSERT INTO ... VALUES (...) statements grouped by table name. */
export function parseInsertStatements(seedInput, tableSchemas = []) {
    const schemaColsByTable = new Map(
        tableSchemas.map((tbl) => [tbl.tableName.toLowerCase(), tbl.columns.map((c) => c.name)]),
    );
    const grouped = new Map();
    for (const stmt of splitStatements(seedInput)) {
        const match = /^INSERT\s+(?:IGNORE\s+)?INTO\s+([^\s(]+)\s*(?:\(([^)]*)\))?\s*VALUES\s*([\s\S]+)$/i.exec(stmt);
        if (!match) continue;
        const tableName = unquoteIdentifier(match[1]);
        const key = tableName.toLowerCase();
        const explicitCols = match[2] ? splitTopLevelCommas(match[2]).map(unquoteIdentifier) : null;
        const rows = parseValueTuples(match[3]);
        if (!grouped.has(key)) {
            grouped.set(key, {
                tableName,
                columns: explicitCols || schemaColsByTable.get(key) || [],
                rows: [],
            });
        }
        const entry = grouped.get(key);
        if (!entry.columns.length && explicitCols?.length) entry.columns = explicitCols;
        entry.rows.push(...rows);
    }
    return [...grouped.values()];
}

/** Pick the active dialect entry from a dialect-keyed SQL sample object. */
export function pickSqlDialectPayload(payload, preferredDialect = 'postgresql') {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    if (Array.isArray(payload.schema) || Array.isArray(payload.seed) || Array.isArray(payload.columns)) {
        return { dialect: preferredDialect || 'sql', data: payload };
    }
    const order = [preferredDialect, 'postgresql', 'mysql', ...Object.keys(payload)].filter(Boolean);
    for (const key of order) {
        if (Object.hasOwn(payload, key) && payload[key] && typeof payload[key] === 'object') {
            return { dialect: key, data: payload[key] };
        }
    }
    return null;
}

/** Format a CodeNavi typed SQL cell envelope or raw scalar without losing precision. */
export function formatSqlCellValue(cell) {
    if (cell === null || cell === undefined) return { text: 'NULL', isNull: true };
    if (typeof cell === 'object' && !Array.isArray(cell) && 'type' in cell) {
        if (cell.type === 'null' || cell.value === null || cell.value === undefined) {
            return { text: 'NULL', isNull: true };
        }
        return { text: String(cell.value), isNull: false };
    }
    if (typeof cell === 'object') return { text: stringifyJson(cell, 0), isNull: false };
    return { text: String(cell), isNull: false };
}

/** Build clean copyable SQL text for a sample input payload. */
export function formatSqlSampleInputText(input, preferredDialect = 'postgresql') {
    const picked = pickSqlDialectPayload(input, preferredDialect);
    if (!picked) return typeof input === 'string' ? input : stringifyJson(input ?? null, 2);
    const { data } = picked;
    const parts = [];
    if (Array.isArray(data.schema) && data.schema.length) {
        parts.push(formatSqlDdlPretty(data.schema));
    }
    if (Array.isArray(data.seed) && data.seed.length) {
        parts.push(data.seed.map((s) => `${String(s).trim().replace(/;$/, '')};`).join('\n'));
    }
    return parts.length ? parts.join('\n\n') : stringifyJson(data, 2);
}

/** Build clean copyable text for a SQL expected output table. */
export function formatSqlSampleExpectedText(expected, preferredDialect = 'postgresql') {
    const picked = pickSqlDialectPayload(expected, preferredDialect);
    if (!picked || !Array.isArray(picked.data.columns)) {
        return typeof expected === 'string' ? expected : stringifyJson(expected ?? null, 2);
    }
    const headers = picked.data.columns.map((c) => (typeof c === 'string' ? c : c.name));
    const lines = [headers.join('\t')];
    for (const row of Array.isArray(picked.data.rows) ? picked.data.rows : []) {
        lines.push((Array.isArray(row) ? row : []).map((cell) => formatSqlCellValue(cell).text).join('\t'));
    }
    return lines.join('\n');
}

function buildCellEl(cell, createEl) {
    if (cell.isNull) {
        return createEl('td', { class: 'cn-sql-cell-null' }, [
            createEl('span', { class: 'cn-sql-null', text: 'NULL' }),
        ]);
    }
    return createEl('td', { class: 'cn-sql-cell', text: cell.text });
}

function buildStructuredTable({ headers, rows, caption, createEl }) {
    const thead = createEl('thead', {}, [
        createEl(
            'tr',
            {},
            headers.map((col) => {
                if (typeof col === 'string') return createEl('th', { scope: 'col', text: col });
                return createEl('th', { scope: 'col' }, [
                    createEl('span', { class: 'cn-sql-col-name', text: col.name }),
                    col.type ? createEl('span', { class: 'cn-sql-col-type', text: col.type }) : null,
                ].filter(Boolean));
            }),
        ),
    ]);
    const tbody = createEl(
        'tbody',
        {},
        rows.map((cells) => createEl('tr', {}, cells.map((cell) => buildCellEl(cell, createEl)))),
    );
    return createEl('div', { class: 'cn-sql-table-wrap' }, [
        createEl('table', { class: 'cn-sql-table' }, [
            caption ? createEl('caption', { class: 'cn-sr-only', text: caption }) : null,
            thead,
            tbody,
        ].filter(Boolean)),
    ]);
}

/** Render structured schema cards + collapsible formatted CREATE TABLE DDL. */
export function renderSqlSchemaSection(sqlSchema, { t, createEl = el }) {
    const tables = parseCreateTableStatements(sqlSchema);
    const prettyDdl = formatSqlDdlPretty(sqlSchema);
    if (!tables.length) {
        return createEl('pre', { class: 'cn-pre cn-sql-ddl', text: prettyDdl });
    }
    const cards = tables.map((tbl) =>
        createEl('div', { class: 'cn-sql-schema-card' }, [
            createEl('div', { class: 'cn-sql-card-head' }, [
                createEl('strong', { class: 'cn-sql-table-name', text: tbl.tableName }),
                createEl('span', {
                    class: 'cn-sql-row-count',
                    text: `${tbl.columns.length} ${t('cột', 'cols')}`,
                }),
            ]),
            buildStructuredTable({
                headers: [t('Cột', 'Column'), t('Kiểu dữ liệu', 'Type'), t('Ràng buộc', 'Constraints')],
                rows: tbl.columns.map((col) => [
                    { text: col.name, isNull: false },
                    { text: col.type, isNull: false },
                    { text: col.constraints || '—', isNull: false },
                ]),
                caption: tbl.tableName,
                createEl,
            }),
            tbl.tableConstraints.length
                ? createEl('p', { class: 'cn-sql-table-notes', text: tbl.tableConstraints.join(' · ') })
                : null,
        ].filter(Boolean)),
    );
    const ddlDetails = createEl('details', { class: 'cn-sql-ddl-details' }, [
        createEl('summary', { text: t('Xem mã CREATE TABLE', 'View CREATE TABLE DDL') }),
        createEl('pre', { class: 'cn-pre cn-sql-ddl', text: prettyDdl }),
    ]);
    return createEl('div', { class: 'cn-sql-schema-group' }, [...cards, ddlDetails]);
}

/** Render SQL sample input as structured seed tables + collapsible SQL DDL/seed. */
export function renderSqlSampleInput(input, { dialect = 'postgresql', t, createEl = el }) {
    const picked = pickSqlDialectPayload(input, dialect);
    if (!picked) {
        return createEl('pre', { class: 'cn-pre', text: stringifyJson(input ?? null, 2) });
    }
    const { data } = picked;
    const schemaList = Array.isArray(data.schema) ? data.schema : [];
    const seedList = Array.isArray(data.seed) ? data.seed : [];
    if (!schemaList.length && !seedList.length) {
        return createEl('pre', { class: 'cn-pre', text: stringifyJson(data, 2) });
    }
    const tables = parseCreateTableStatements(schemaList);
    const seeds = parseInsertStatements(seedList, tables);
    const blocks = [];

    if (seeds.length) {
        for (const seedTbl of seeds) {
            const maxCols = Math.max(seedTbl.columns.length, ...seedTbl.rows.map((r) => r.length));
            const headers = Array.from({ length: maxCols }, (_, idx) => seedTbl.columns[idx] || `col_${idx + 1}`);
            blocks.push(
                createEl('div', { class: 'cn-sql-sample-card' }, [
                    createEl('div', { class: 'cn-sql-card-head' }, [
                        createEl('strong', { class: 'cn-sql-table-name', text: seedTbl.tableName }),
                        createEl('span', {
                            class: 'cn-sql-row-count',
                            text: `${seedTbl.rows.length} ${t('dòng mẫu', seedTbl.rows.length === 1 ? 'row' : 'rows')}`,
                        }),
                    ]),
                    buildStructuredTable({
                        headers,
                        rows: seedTbl.rows,
                        caption: `${seedTbl.tableName} sample rows`,
                        createEl,
                    }),
                ]),
            );
        }
    } else if (tables.length) {
        for (const tbl of tables) {
            blocks.push(
                createEl('div', { class: 'cn-sql-sample-card' }, [
                    createEl('div', { class: 'cn-sql-card-head' }, [
                        createEl('strong', { class: 'cn-sql-table-name', text: tbl.tableName }),
                        createEl('span', { class: 'cn-sql-row-count', text: t('0 dòng mẫu', '0 rows') }),
                    ]),
                ]),
            );
        }
    }

    const rawSqlParts = [];
    if (schemaList.length) rawSqlParts.push(formatSqlDdlPretty(schemaList));
    if (seedList.length) rawSqlParts.push(seedList.map((s) => `${String(s).trim().replace(/;$/, '')};`).join('\n'));
    if (rawSqlParts.length) {
        blocks.push(
            createEl('details', { class: 'cn-sql-ddl-details' }, [
                createEl('summary', { text: t('Xem SQL khởi tạo', 'View SQL setup') }),
                createEl('pre', { class: 'cn-pre cn-sql-ddl', text: rawSqlParts.join('\n\n') }),
            ]),
        );
    }
    return createEl('div', { class: 'cn-sql-sample-group' }, blocks);
}

/** Render SQL expected output envelope as a formatted typed result table. */
export function renderSqlSampleExpected(expected, { dialect = 'postgresql', t, createEl = el }) {
    const picked = pickSqlDialectPayload(expected, dialect);
    if (!picked || !Array.isArray(picked.data.columns)) {
        return createEl('pre', {
            class: 'cn-pre',
            text: typeof expected === 'string' ? expected : stringifyJson(expected ?? null, 2),
        });
    }
    const headers = picked.data.columns.map((c) =>
        typeof c === 'string' ? { name: c, type: '' } : { name: c.name, type: c.type || '' },
    );
    const rows = (Array.isArray(picked.data.rows) ? picked.data.rows : []).map((row) =>
        (Array.isArray(row) ? row : []).map((cell) => formatSqlCellValue(cell)),
    );
    const body = rows.length
        ? buildStructuredTable({
              headers,
              rows,
              caption: t('Kết quả mong đợi', 'Expected output'),
              createEl,
          })
        : createEl('p', {
              class: 'cn-sql-empty-rows',
              text: t('0 dòng kết quả (bảng rỗng).', '0 rows returned (empty result set).'),
          });
    return createEl('div', { class: 'cn-sql-sample-card' }, [
        createEl('div', { class: 'cn-sql-card-head' }, [
            createEl('strong', { class: 'cn-sql-table-name', text: t('Bảng kết quả', 'Result table') }),
            createEl('span', {
                class: 'cn-sql-row-count',
                text: `${rows.length} ${t('dòng', rows.length === 1 ? 'row' : 'rows')}`,
            }),
        ]),
        body,
    ]);
}
