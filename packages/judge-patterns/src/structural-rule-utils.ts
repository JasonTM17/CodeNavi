import type { ParsedSymbols } from './symbol-extractor.ts';

export function getScopeBodies(symbols: ParsedSymbols, stripped: string, names?: string[], exclude?: string[]): Array<{ name: string; body: string }> {
    const out: Array<{ name: string; body: string }> = [];
    const ex = new Set(exclude || []);
    const inc = names && names.length ? new Set(names) : null;

    for (const t of symbols.types) {
        if (ex.has(t.name)) continue;
        if (inc && !inc.has(t.name)) continue;
        const extra = (symbols.outOfLineMethods.get(t.name) || []).join('\n');
        out.push({ name: t.name, body: `${t.body}\n${extra}` });
    }
    for (const f of symbols.functions) {
        if (ex.has(f.name)) continue;
        if (inc && !inc.has(f.name)) continue;
        out.push({ name: f.name, body: f.body });
    }
    if (!inc && out.length === 0) {
        out.push({ name: '<module>', body: stripped });
    }
    return out;
}

export function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
