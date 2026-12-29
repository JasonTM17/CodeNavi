import { el, showTable } from '../../core/ui/dom.mjs';
import { getLocale } from '../../core/i18n/i18n.mjs';
import { tg } from '../../core/i18n/strings/game.mjs';

const SQL_CONSTRAINTS_VI =
    'Một truy vấn chỉ đọc; tối đa 65.536 byte mã SQL, 10.000 dòng kết quả và 4 MiB output. Giá trị integer có thể vượt 2^53; giữ độ chính xác decimal. Tuân theo kiểu và tên cột đã mô tả.';
const SQL_CONSTRAINTS_EN =
    'Single read-only query; up to 65,536 bytes of SQL, 10,000 result rows, and 4 MiB output. Integer values may exceed 2^53; preserve decimal precision. Match the described column names and types.';

/** Split top-level comma-separated SQL items while ignoring commas inside quotes or parens. */
function splitTopLevelSql(input) {
    const items = [];
    let current = '';
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        const next = input[i + 1];
        if (inSingle) {
            current += ch;
            if (ch === '\\' && next !== undefined) {
                current += next;
                i += 1;
            } else if (ch === "'" && next === "'") {
                current += next;
                i += 1;
            } else if (ch === "'") {
                inSingle = false;
            }
            continue;
        }
        if (inDouble) {
            current += ch;
            if (ch === '"' && next === '"') {
                current += next;
                i += 1;
            } else if (ch === '"') {
                inDouble = false;
            }
            continue;
        }
        if (ch === "'") {
            inSingle = true;
            current += ch;
        } else if (ch === '"') {
            inDouble = true;
            current += ch;
        } else if (ch === '(') {
            depth += 1;
            current += ch;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
            current += ch;
        } else if (ch === ',' && depth === 0) {
            if (current.trim()) items.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim()) items.push(current.trim());
    return items;
}

/** Split semicolon-separated SQL statements outside quotes. */
function splitSqlStatements(sql) {
    const out = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < sql.length; i += 1) {
        const ch = sql[i];
        const next = sql[i + 1];
        if (inSingle) {
            current += ch;
            if (ch === '\\' && next !== undefined) {
                current += next;
                i += 1;
            } else if (ch === "'" && next === "'") {
                current += next;
                i += 1;
            } else if (ch === "'") {
                inSingle = false;
            }
            continue;
        }
        if (inDouble) {
            current += ch;
            if (ch === '"' && next === '"') {
                current += next;
                i += 1;
            } else if (ch === '"') {
                inDouble = false;
            }
            continue;
        }
        if (ch === "'") {
            inSingle = true;
            current += ch;
        } else if (ch === '"') {
            inDouble = true;
            current += ch;
        } else if (ch === ';') {
            if (current.trim()) out.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim()) out.push(current.trim());
    return out;
}

function unquoteSqlLiteral(raw) {
    const token = String(raw ?? '').trim();
    if (/^NULL$/i.test(token)) return { value: 'NULL', isNull: true, isNumeric: false };
    if (token.startsWith("'") && token.endsWith("'") && token.length >= 2) {
        const inner = token.slice(1, -1).replace(/''/g, "'").replace(/\\'/g, "'");
        return { value: inner, isNull: false, isNumeric: false };
    }
    const isNumeric = /^-?\d+(?:\.\d+)?$/.test(token);
    return { value: token, isNull: false, isNumeric };
}

function parseCreateTable(stmt) {
    const match = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"'\w.]+)\s*\(([\s\S]+)\)\s*$/i.exec(stmt.trim());
    if (!match) return null;
    const tableName = match[1].replace(/[`"']/g, '');
    const cols = splitTopLevelSql(match[2]).map((entry) => {
        const parts = entry.trim().split(/\s+/);
        if (parts.length < 2) return { name: entry.trim(), type: '' };
        const name = parts[0].replace(/[`"']/g, '');
        const type = parts.slice(1).join(' ');
        return { name, type };
    });
    return { name: tableName, columns: cols };
}

function parseInsertStatement(stmt) {
    const match = /^INSERT\s+INTO\s+([`"'\w.]+)\s*\(([^)]+)\)\s*VALUES\s*([\s\S]+)$/i.exec(stmt.trim());
    if (!match) return null;
    const tableName = match[1].replace(/[`"']/g, '');
    const columns = splitTopLevelSql(match[2]).map((c) => c.replace(/[`"']/g, ''));
    const tupleTexts = [];
    const valuesPart = match[3];
    let i = 0;
    while (i < valuesPart.length) {
        if (valuesPart[i] !== '(') {
            i += 1;
            continue;
        }
        let depth = 0;
        let inSingle = false;
        let start = i + 1;
        let j = i;
        while (j < valuesPart.length) {
            const ch = valuesPart[j];
            const next = valuesPart[j + 1];
            if (inSingle) {
                if (ch === '\\' && next !== undefined) {
                    j += 2;
                    continue;
                }
                if (ch === "'" && next === "'") {
                    j += 2;
                    continue;
                }
                if (ch === "'") inSingle = false;
                j += 1;
                continue;
            }
            if (ch === "'") inSingle = true;
            else if (ch === '(') depth += 1;
            else if (ch === ')') {
                depth -= 1;
                if (depth === 0) {
                    tupleTexts.push(valuesPart.slice(start, j));
                    i = j + 1;
                    break;
                }
            }
            j += 1;
        }
        if (depth !== 0) break;
    }
    const rows = tupleTexts.map((tuple) => splitTopLevelSql(tuple).map(unquoteSqlLiteral));
    return { name: tableName, columns, rows };
}

function pickDialectPayload(obj, dialect) {
    if (!obj || typeof obj !== 'object') return null;
    if (dialect && Object.hasOwn(obj, dialect)) return obj[dialect];
    if (Object.hasOwn(obj, 'postgresql')) return obj.postgresql;
    if (Object.hasOwn(obj, 'mysql')) return obj.mysql;
    const firstKey = Object.keys(obj)[0];
    return firstKey ? obj[firstKey] : null;
}

function formatSqlCell(cell) {
    if (cell === null || cell === undefined) {
        return { value: 'NULL', isNull: true, isNumeric: false };
    }
    if (typeof cell === 'object' && 'type' in cell) {
        if (cell.type === 'null' || cell.value === null || cell.value === undefined) {
            return { value: 'NULL', isNull: true, isNumeric: false };
        }
        const isNumeric = cell.type === 'integer' || cell.type === 'decimal' || cell.type === 'float' || cell.type === 'number';
        return { value: String(cell.value), isNull: false, isNumeric };
    }
    const isNumeric = typeof cell === 'number';
    return { value: String(cell), isNull: false, isNumeric };
}

function renderDataCell(parsed) {
    if (parsed.isNull) {
        return el('td', { class: 'cn-sql-cell-null' }, [el('span', { class: 'cn-sql-null-badge', text: 'NULL' })]);
    }
    return el('td', {
        class: parsed.isNumeric ? 'cn-sql-cell-num' : undefined,
        text: parsed.value,
    });
}

function copyTextSafe(text, buttonEl, defaultLabel) {
    const done = () => {
        if (!buttonEl) return;
        buttonEl.textContent = tg('game.code.copied');
        setTimeout(() => {
            if (buttonEl.isConnected) buttonEl.textContent = defaultLabel;
        }, 1600);
    };
    if (navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => {});
    }
}

export function localizedSqlConstraints(rawConstraints, locale = getLocale()) {
    const text = String(rawConstraints || '').trim();
    if (!text) return '';
    if (locale === 'en' && text === SQL_CONSTRAINTS_VI) return SQL_CONSTRAINTS_EN;
    if (locale !== 'en' && text === SQL_CONSTRAINTS_EN) return SQL_CONSTRAINTS_VI;
    return text;
}

/** Build structured DDL schema cards + raw collapsible SQL block. */
export function buildSqlSchemaSection(problem, dialect) {
    const sampleInput = pickDialectPayload(problem?.samples?.[0]?.input, dialect);
    const schemaList = Array.isArray(sampleInput?.schema) && sampleInput.schema.length
        ? sampleInput.schema.map(String)
        : (typeof problem?.sqlSchema === 'string' && problem.sqlSchema.trim()
            ? splitSqlStatements(problem.sqlSchema)
            : []);
    if (!schemaList.length) return null;

    const rawDdl = schemaList.map((stmt) => stmt.trim().replace(/;?$/, ';')).join('\n');
    const parsedTables = schemaList.map(parseCreateTable).filter(Boolean);
    const heading = el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.code.schema') });
    const copyLabel = tg('game.code.copyDdl');
    const copyBtn = el('button', {
        type: 'button',
        class: 'cn-game-sql-copy-btn',
        text: copyLabel,
        onclick: () => copyTextSafe(rawDdl, copyBtn, copyLabel),
    });

    const body = parsedTables.length === schemaList.length
        ? el('div', { class: 'cn-sql-schema-list' }, parsedTables.map((table) =>
            el('div', { class: 'cn-sql-schema cn-game-sql-schema-card' }, [
                el('div', { class: 'cn-game-sql-schema-head' }, [
                    el('code', { class: 'cn-game-sql-table-name', text: table.name }),
                    el('span', { class: 'cn-game-sql-col-count', text: `${table.columns.length} cols` }),
                ]),
                el('div', { class: 'cn-game-sql-cols' }, table.columns.map((col) =>
                    el('div', { class: 'cn-game-sql-col' }, [
                        el('span', { class: 'cn-game-sql-col-name', text: col.name }),
                        col.type ? el('span', { class: 'cn-game-sql-col-type', text: col.type }) : null,
                    ].filter(Boolean)),
                )),
            ]),
        ))
        : el('pre', { class: 'cn-sql-schema cn-game-sql-ddl-pre' }, [el('code', { text: rawDdl })]);

    const rawToggle = el('details', { class: 'cn-game-sql-raw-ddl' }, [
        el('summary', { class: 'cn-game-sql-raw-summary', text: tg('game.code.rawDdl') }),
        el('pre', { class: 'cn-sql-schema cn-game-sql-ddl-pre' }, [el('code', { text: rawDdl })]),
    ]);

    return el('div', { class: 'cn-game-pattern-section cn-game-sql-section' }, [
        el('div', { class: 'cn-game-sql-section-head' }, [heading, copyBtn]),
        body,
        parsedTables.length === schemaList.length ? rawToggle : null,
    ].filter(Boolean));
}

/** Build structured sample input tables and expected output table for one dialect. */
export function buildSqlSamplesSection(problem, dialect) {
    const samples = Array.isArray(problem?.samples) ? problem.samples : [];
    if (!samples.length) return null;

    const cards = samples.map((sample, idx) => {
        const inputPayload = pickDialectPayload(sample?.input, dialect);
        const expectedPayload = pickDialectPayload(sample?.expected, dialect);
        const seeds = Array.isArray(inputPayload?.seed) ? inputPayload.seed : [];
        const seedTables = seeds.map((s) => parseInsertStatement(String(s))).filter(Boolean);

        const inputBlocks = [];
        if (seedTables.length) {
            for (const tbl of seedTables) {
                const rows = tbl.rows.map((cells) => el('tr', {}, cells.map(renderDataCell)));
                inputBlocks.push(el('div', { class: 'cn-game-sql-table-block' }, [
                    el('div', { class: 'cn-game-sql-table-label' }, [
                        el('code', { class: 'cn-game-sql-table-name', text: tbl.name }),
                        el('span', { class: 'cn-game-sql-row-meta', text: tg('game.code.rowCount', { count: tbl.rows.length }) }),
                    ]),
                    rows.length
                        ? el('div', { class: 'cn-sql-table' }, [showTable(tbl.columns, rows)])
                        : el('p', { class: 'cn-game-sql-empty', text: tg('game.code.emptyRows') }),
                ]));
            }
        } else if (seeds.length) {
            inputBlocks.push(el('pre', { class: 'cn-sql-schema cn-game-sql-ddl-pre' }, [
                el('code', { text: seeds.join('\n') }),
            ]));
        }

        const expectedBlocks = [];
        if (expectedPayload && Array.isArray(expectedPayload.columns)) {
            const cols = expectedPayload.columns.map((c) => (typeof c === 'string' ? c : (c.type ? `${c.name}` : c.name)));
            const rowList = Array.isArray(expectedPayload.rows) ? expectedPayload.rows : [];
            const rows = rowList.map((row) =>
                el('tr', {}, (Array.isArray(row) ? row : []).map((cell) => renderDataCell(formatSqlCell(cell)))),
            );
            expectedBlocks.push(el('div', { class: 'cn-game-sql-table-block' }, [
                rows.length
                    ? el('div', { class: 'cn-sql-table' }, [showTable(cols, rows)])
                    : el('p', { class: 'cn-game-sql-empty', text: tg('game.code.emptyRows') }),
            ]));
        }

        return el('div', { class: 'cn-game-sql-sample-card' }, [
            samples.length > 1
                ? el('p', { class: 'cn-game-sql-sample-title', text: `${tg('game.code.sample')} ${idx + 1}` })
                : null,
            inputBlocks.length
                ? el('div', { class: 'cn-game-sql-group' }, [
                    el('h4', { class: 'cn-game-sql-subhead', text: tg('game.code.sampleInput') }),
                    ...inputBlocks,
                ])
                : null,
            expectedBlocks.length
                ? el('div', { class: 'cn-game-sql-group' }, [
                    el('h4', { class: 'cn-game-sql-subhead', text: tg('game.code.sampleExpected') }),
                    ...expectedBlocks,
                ])
                : null,
            sample?.explanation
                ? el('p', { class: 'cn-game-sql-explanation', text: String(sample.explanation) })
                : null,
        ].filter(Boolean));
    });

    return el('div', { class: 'cn-game-pattern-section cn-game-sql-section' }, [
        el('div', { class: 'cn-game-sql-section-head' }, [
            el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.code.sample') }),
            dialect ? el('span', { class: 'cn-game-sql-dialect', text: dialect }) : null,
        ].filter(Boolean)),
        ...cards,
    ]);
}
