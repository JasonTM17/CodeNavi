// Only the loopback proxy activates this translation. Spring owns session,
// visibility, active revision, worker availability and all submission state.
let editorData;
async function problem(request, seed, options) {
    const detail = await request('/catalog/problems/' + seed.id, undefined, options);
    if (detail.docId !== seed.id || detail.mode !== seed.mode || !detail.activeRevisionId) {
        throw new Error('Spring local catalog mismatch');
    }
    return { ...seed, title: detail.title, problemId: seed.id, revisionId: detail.activeRevisionId,
        runtimes: seed.runtimes, progress: 'unattempted' };
}

function record(item) {
    const lifecycle = item.lifecycle === 'cancelled' ? 'canceled' : item.lifecycle;
    // Spring summaries have generation but no event counter. Preserve the
    // monotone lifecycle order within a generation for the IDE poll reducer.
    const order = { queued: 0, running: 1, checking: 2, finished: 3, canceled: 3 };
    return { ...item, problemId: item.pid ?? item.problemId, lifecycle,
        sequence: item.sequence ?? order[lifecycle] ?? 0 };
}

export async function localRequest(request, path, body, options) {
    const url = new URL(path, location.origin);
    const route = url.pathname;
    const catalog = /^\/problems(?:\/(\d+))?$/.exec(route);
    const create = body !== undefined && ['/runs', '/submissions'].includes(route);
    if (catalog || create) {
        if (!editorData) {
            const response = await fetch('/codenavi/local-editor.json', { signal: options?.signal });
            if (!response.ok) throw new Error('Local editor unavailable');
            editorData = await response.json();
        }
        if (catalog && !catalog[1]) {
            const items = await Promise.all(editorData.map(seed => problem(request, seed, options)));
            return { items, page: 1, total: items.length, pageSize: items.length };
        }
        const seed = editorData.find(item => item.id === Number(create ? body.problemId : catalog[1]));
        if (!seed) throw new Error('Unknown local problem');
        if (!create) return problem(request, seed, options);
        if (!seed.runtimes.includes(body.runtimeId)) throw new Error('Unsupported local runtime');
        return record(await request(path, { ...body, mode: seed.mode }, options));
    }
    if (route === '/submissions' && body === undefined) {
        const rows = await request('/submissions?limit=100', undefined, options);
        const pid = url.searchParams.get('problemId');
        const items = rows.filter(row => !pid || String(row.pid) === pid).map(record);
        return { items, total: items.length, page: 1, pageSize: 100, localHistory: true };
    }
    if (/^\/submissions\/[a-f0-9-]+(?:\/cancel)?$/.test(route)) {
        const result = await request(path, body, options);
        if (route.endsWith('/cancel')) return record(await request('/submissions/' + result.recordId, undefined, options));
        return record(result);
    }
    return request(path, body, options);
}
