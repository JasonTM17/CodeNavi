/**
 * Shared queue-based BFS traversal for System Design topology reachability (U17.B §2).
 * Pure and dependency-free: callers decide their own start-node policy (strict vs lenient
 * when `client_ingress` is absent). Never imports preflight.mjs, rag.mjs or topology.mjs.
 */

/**
 * Traverse reachable node IDs with a FIFO queue starting from `startIds`.
 *
 * - Node identity is `String(node.id)` (`1` matches `"1"`, while `"01"` stays distinct).
 * - `startIds` is normalized with `String(...)` and filtered to IDs present in `nodes`.
 * - Edges whose `from` or `to` endpoint is null/undefined or absent from `nodes` are ignored.
 * - Cycles and self-loops are safe (`seen` prevents revisiting); disconnected clusters are
 *   only reached when a node of that cluster is in `startIds`.
 *
 * Returns a `Set<string>` whose insertion order is deterministic FIFO BFS discovery order.
 */
export function traverseReachableFromStarts(nodes, edges, startIds) {
    const nodeList = Array.isArray(nodes) ? nodes : [];
    const edgeList = Array.isArray(edges) ? edges : [];
    const ids = new Set();
    for (const node of nodeList) {
        if (!node || typeof node !== 'object' || node.id === undefined || node.id === null) continue;
        ids.add(String(node.id));
    }

    const adj = new Map();
    for (const id of ids) adj.set(id, []);
    for (const edge of edgeList) {
        if (!edge || typeof edge !== 'object' || edge.from === undefined || edge.from === null || edge.to === undefined || edge.to === null) {
            continue;
        }
        const from = String(edge.from);
        const to = String(edge.to);
        if (ids.has(from) && ids.has(to)) adj.get(from).push(to);
    }

    const seen = new Set();
    const queue = [];
    if (startIds !== undefined && startIds !== null && typeof startIds[Symbol.iterator] === 'function') {
        for (const rawStart of startIds) {
            if (rawStart === undefined || rawStart === null) continue;
            const start = String(rawStart);
            if (ids.has(start) && !seen.has(start)) {
                seen.add(start);
                queue.push(start);
            }
        }
    }

    let head = 0;
    while (head < queue.length) {
        const current = queue[head++];
        for (const next of adj.get(current) || []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return seen;
}
