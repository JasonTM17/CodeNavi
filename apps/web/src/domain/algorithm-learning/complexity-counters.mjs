/**
 * TC-57 — Operation counters, Kahn DAG scheduling, graph paths and contrast pairs.
 * Browser-safe pure module. Never measures wall-time as a complexity signal:
 * counters are integer variables incremented inside real algorithm loops.
 */

export const COMPLEXITY_CONTRASTS = Object.freeze({
    closedVsHalfOpen: ['2', '75'],
    bfsVsDijkstra: ['3', '74'],
    knapsack01VsUnbounded: ['4', '72'],
});

/**
 * Brute-force pair search counting `pairsChecked` = number of (i, j) pairs with i < j
 * actually examined. Early exit when a pair is found; full C(n,2) when no answer exists.
 */
export function bruteForcePairSearch(values, target) {
    const arr = Array.isArray(values) ? values : [];
    const n = arr.length;
    let pairsChecked = 0;
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            pairsChecked += 1;
            if (arr[i] + arr[j] === target) {
                return {
                    algorithm: 'brute-force-pairs',
                    found: true,
                    pair: [i, j],
                    pairsChecked,
                    logicalOps: pairsChecked,
                    extraSpaceLabel: 'O(1)',
                    auxiliarySpace: 'O(1)',
                    timeLabel: 'O(n^2)',
                    comparisonKey: 'time:O(n^2)|space:O(1)',
                    n,
                };
            }
        }
    }
    return {
        algorithm: 'brute-force-pairs',
        found: false,
        pair: null,
        pairsChecked,
        logicalOps: pairsChecked,
        extraSpaceLabel: 'O(1)',
        auxiliarySpace: 'O(1)',
        timeLabel: 'O(n^2)',
        comparisonKey: 'time:O(n^2)|space:O(1)',
        n,
    };
}

/**
 * One-pass hash table pair search.
 * Counter definition (consistent and documented):
 * - `tableLookups` = number of complement lookups in the hash table, exactly ONE
 *   lookup per element visited (`seen.has(complement)`). `hashLookups` is an alias.
 * - `tableLookupPasses` = number of elements visited for lookup (= `iterations`).
 * - `insertions` = number of entries inserted into the auxiliary hash table.
 * - `logicalOps` = `tableLookups` (one complement lookup per loop iteration).
 * On a no-solution input all n elements are visited, so tableLookups = n (4 -> 8).
 * Auxiliary space is O(n) (up to n map entries).
 */
export function hashTablePairSearch(values, target) {
    const arr = Array.isArray(values) ? values : [];
    const seen = new Map();
    let tableLookups = 0;
    let tableLookupPasses = 0;
    let insertions = 0;
    for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        const complement = target - v;
        tableLookups += 1; // one lookup pass per element (has/get pair counted once)
        tableLookupPasses += 1;
        if (seen.has(complement)) {
            return {
                algorithm: 'hash-table-one-pass',
                found: true,
                pair: [seen.get(complement), i],
                tableLookups,
                hashLookups: tableLookups,
                tableLookupPasses,
                lookups: tableLookups,
                insertions,
                logicalOps: tableLookups,
                extraSpaceLabel: 'O(n)',
                auxiliarySpace: 'O(n)',
                timeLabel: 'O(n)',
                comparisonKey: 'time:O(n)|space:O(n)',
                n: arr.length,
            };
        }
        seen.set(v, i);
        insertions += 1;
    }
    return {
        algorithm: 'hash-table-one-pass',
        found: false,
        pair: null,
        tableLookups,
        hashLookups: tableLookups,
        tableLookupPasses,
        lookups: tableLookups,
        insertions,
        logicalOps: tableLookups,
        extraSpaceLabel: 'O(n)',
        auxiliarySpace: 'O(n)',
        timeLabel: 'O(n)',
        comparisonKey: 'time:O(n)|space:O(n)',
        n: arr.length,
    };
}

/**
 * Compare two strategy measurements using logical operation counts and auxiliary
 * space ONLY. Any wallTimeMs / simulatedWallTimeMs fields are deliberately ignored.
 */
export function compareComplexityResults(a, b) {
    const rankSpace = (label) => (label === 'O(1)' ? 0 : label === 'O(n)' ? 1 : 2);
    const rankTime = (key) => {
        if (key.startsWith('time:O(n)|')) return 0;
        if (key.startsWith('time:O(n log n)|')) return 1;
        return 2;
    };
    const countA = a.pairsChecked ?? a.tableLookups ?? a.logicalOps;
    const countB = b.pairsChecked ?? b.tableLookups ?? b.logicalOps;
    const timeWinner = a.comparisonKey !== b.comparisonKey
        ? (rankTime(a.comparisonKey) < rankTime(b.comparisonKey) ? a.algorithm : b.algorithm)
        : (countA <= countB ? a.algorithm : b.algorithm);
    const spaceWinner = rankSpace(a.auxiliarySpace) <= rankSpace(b.auxiliarySpace) ? a.algorithm : b.algorithm;
    return {
        basis: 'logical-counters-and-auxiliary-space-only',
        wallTimeUsed: false,
        countA,
        countB,
        countsRatioBOverA: countA > 0 ? countB / countA : null,
        timeWinner,
        spaceWinner,
        tradeoff: `${b.algorithm} đổi bộ nhớ phụ ${b.auxiliarySpace} để giảm số phép kiểm tra so với ${a.algorithm} (${a.auxiliarySpace})`,
    };
}

/**
 * Deterministic Kahn topological sort.
 * `nodes`: iterable of node IDs (strings or numbers) OR non-negative integer count.
 * `edges`: array of [u, v] meaning u must precede v (edge u -> v).
 */
export function topologicalSortKahn(nodesInput, edges = [], options = {}) {
    const nodes = Number.isInteger(nodesInput) && nodesInput >= 0
        ? Array.from({ length: nodesInput }, (_, i) => i)
        : [...nodesInput];
    const nodeSet = new Set(nodes);
    const adjacency = new Map(nodes.map((n) => [n, new Set()]));
    const indegree = new Map(nodes.map((n) => [n, 0]));
    const unknown = [];
    for (const [u, v] of edges) {
        if (!nodeSet.has(u) || !nodeSet.has(v)) unknown.push([u, v]);
        if (adjacency.has(u) && nodeSet.has(v) && !adjacency.get(u).has(v)) {
            adjacency.get(u).add(v);
            indegree.set(v, indegree.get(v) + 1);
        }
    }
    const less = options.numeric === false
        ? (a, b) => String(a).localeCompare(String(b))
        : (a, b) => {
            if (typeof a === 'number' && typeof b === 'number') return a - b;
            if (options.numericIds) return Number(a) - Number(b);
            return String(a).localeCompare(String(b));
        };
    const ready = nodes.filter((n) => indegree.get(n) === 0).sort(less);
    const order = [];
    let processedCount = 0;
    let edgesRelaxed = 0;
    while (ready.length) {
        const current = ready.shift();
        order.push(current);
        processedCount += 1;
        for (const next of [...adjacency.get(current)].sort(less)) {
            edgesRelaxed += 1;
            indegree.set(next, indegree.get(next) - 1);
            if (indegree.get(next) === 0) {
                ready.push(next);
                ready.sort(less);
            }
        }
    }
    const hasCycle = processedCount !== nodes.length;
    // Exact cycle participants: nodes u that can reach themselves via >=1 edge.
    const cycleNodes = hasCycle ? nodes.filter((start) => {
        const seen = new Set();
        const stack = [...adjacency.get(start)];
        while (stack.length) {
            const cur = stack.pop();
            if (cur === start) return true;
            if (!seen.has(cur)) {
                seen.add(cur);
                stack.push(...adjacency.get(cur));
            }
        }
        return false;
    }).sort(less) : [];

    return {
        hasCycle,
        schedulable: !hasCycle,
        topologicalOrder: hasCycle ? null : order,
        order: hasCycle ? null : order,
        cycleNodes,
        steps: processedCount,
        processedCount,
        edgesRelaxed,
        nodesWithUnknownEdges: unknown,
    };
}

/** BFS on an undirected unweighted graph (level 3, 03-station-route). Returns hops or -1. */
export function bfsShortestPath(n, undirectedEdges, source, target) {
    if (source === target) return { hops: 0, path: [source] };
    const adj = Array.from({ length: n }, () => []);
    for (const [u, v] of undirectedEdges) {
        adj[u].push(v);
        adj[v].push(u);
    }
    const dist = new Array(n).fill(-1);
    const prev = new Array(n).fill(-1);
    const queue = [source];
    dist[source] = 0;
    for (let head = 0; head < queue.length; head++) {
        const u = queue[head];
        for (const v of adj[u]) {
            if (dist[v] !== -1) continue;
            dist[v] = dist[u] + 1;
            prev[v] = u;
            if (v === target) {
                const path = [];
                for (let x = target; x !== -1; x = prev[x]) path.push(x);
                path.reverse();
                return { hops: dist[v], path };
            }
            queue.push(v);
        }
    }
    return { hops: -1, path: [] };
}

export function bfsShortestHops(n, undirectedEdges, source, target) {
    return bfsShortestPath(n, undirectedEdges, source, target).hops;
}

/** Dijkstra on a directed graph with non-negative weights (level 74, 27-dijkstra-latency). */
export function dijkstraShortestPath(n, directedWeightedEdges, source, target) {
    const adj = Array.from({ length: n }, () => []);
    for (const [u, v, w] of directedWeightedEdges) {
        adj[u].push([v, BigInt(w)]);
    }
    const dist = new Array(n).fill(null);
    const prev = new Array(n).fill(-1);
    const done = new Array(n).fill(false);
    dist[source] = 0n;
    for (let iter = 0; iter < n; iter++) {
        let u = -1;
        let best = null;
        for (let i = 0; i < n; i++) {
            if (!done[i] && dist[i] !== null && (best === null || dist[i] < best)) {
                best = dist[i];
                u = i;
            }
        }
        if (u === -1) break;
        done[u] = true;
        if (u === target) break;
        for (const [v, w] of adj[u]) {
            const cand = dist[u] + w;
            if (dist[v] === null || cand < dist[v]) {
                dist[v] = cand;
                prev[v] = u;
            }
        }
    }
    if (dist[target] === null) return { weight: -1, path: [] };
    const path = [];
    for (let x = target; x !== -1; x = prev[x]) path.push(x);
    path.reverse();
    const d = dist[target];
    return { weight: d <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(d) : d.toString(), path };
}

export function dijkstraShortestWeight(n, directedWeightedEdges, source, target) {
    return dijkstraShortestPath(n, directedWeightedEdges, source, target).weight;
}

/* ------------------------------------------------------------------ *
 * Contrast pair 2 (closed [l,r]) vs 75 (half-open [start, end))
 * ------------------------------------------------------------------ */

export function mergeClosedIntervals(intervals) {
    const sorted = intervals.map((iv) => [...iv]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [];
    for (const [l, r] of sorted) {
        if (!out.length || l > out[out.length - 1][1]) out.push([l, r]);
        else if (r > out[out.length - 1][1]) out[out.length - 1][1] = r;
    }
    return out;
}

export function mergeHalfOpenIntervals(intervals) {
    const sorted = intervals.map((iv) => [...iv]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [];
    for (const [l, r] of sorted) {
        if (!out.length || l >= out[out.length - 1][1]) out.push([l, r]);
        else if (r > out[out.length - 1][1]) out[out.length - 1][1] = r;
    }
    return out;
}

/** Sweep-line minimum rooms for half-open [start, end) meetings (level 75). */
export function minMeetingRoomsHalfOpen(intervals) {
    const events = [];
    for (const [start, end] of intervals) {
        events.push([start, 1], [end, -1]);
    }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // -1 (end) before +1 (start) at same time
    let active = 0;
    let peak = 0;
    for (const [, delta] of events) {
        active += delta;
        if (active > peak) peak = active;
    }
    return peak;
}

/** Max simultaneous overlap for closed [l, r] segments at any point x (touching counts). */
export function maxOverlapClosedIntervals(intervals) {
    const points = [...new Set(intervals.flatMap(([l, r]) => [l, r]))];
    let peak = 0;
    for (const x of points) {
        const active = intervals.filter(([l, r]) => l <= x && x <= r).length;
        if (active > peak) peak = active;
    }
    return peak;
}

/* ------------------------------------------------------------------ *
 * Contrast pair 4 (0/1 knapsack) vs 72 (unbounded coin change)
 * ------------------------------------------------------------------ */

function normalizeItems(items) {
    return items.map((it) => Array.isArray(it) ? { weight: it[0], value: it[1] } : { weight: it.weight ?? it.cost, value: it.value });
}

export function knapsack01(items, capacity) {
    const list = normalizeItems(items);
    const dp = new Array(capacity + 1).fill(0);
    for (const { weight, value } of list) {
        for (let b = capacity; b >= weight; b--) {
            dp[b] = Math.max(dp[b], dp[b - weight] + value);
        }
    }
    return dp[capacity];
}

export function unboundedKnapsackValue(items, capacity) {
    const list = normalizeItems(items);
    const dp = new Array(capacity + 1).fill(0);
    for (let b = 1; b <= capacity; b++) {
        for (const { weight, value } of list) {
            if (b >= weight) dp[b] = Math.max(dp[b], dp[b - weight] + value);
        }
    }
    return dp[capacity];
}

/** Level 72 solver: minimum number of coins (unlimited per denomination) or -1. */
export function unboundedCoinChange(coins, amount) {
    const INF = amount + 1;
    const dp = new Array(amount + 1).fill(INF);
    dp[0] = 0;
    for (let sum = 1; sum <= amount; sum++) {
        for (const c of coins) {
            if (sum >= c && dp[sum - c] + 1 < dp[sum]) dp[sum] = dp[sum - c] + 1;
        }
    }
    return dp[amount] === INF ? -1 : dp[amount];
}

/** 0/1 minimum-coin counterpart: each denomination may be used at most once. */
export function knapsack01MinCoins(coins, amount) {
    const dp = new Array(amount + 1).fill(-1);
    dp[0] = 0;
    for (const c of coins) {
        for (let sum = amount; sum >= c; sum--) {
            if (dp[sum - c] !== -1) {
                const cand = dp[sum - c] + 1;
                if (dp[sum] === -1 || cand < dp[sum]) dp[sum] = cand;
            }
        }
    }
    return dp[amount];
}

/** Predict-then-count feedback: never uses wall time; wrong prediction drops to small hand-countable case. */
export function predictThenCount({ predicted, measured, metric = 'pairsChecked', predictedTrend, actualTrend } = {}) {
    const matchesCount = predicted === undefined || predicted === null || predicted === measured[metric];
    const matchesTrend = !predictedTrend || !actualTrend || predictedTrend === actualTrend;
    const matchesPrediction = matchesCount && matchesTrend;
    return {
        matchesPrediction,
        metric,
        predicted: predicted ?? predictedTrend ?? null,
        actual: measured[metric],
        measured,
        explanation: matchesPrediction
            ? `Dự đoán khớp bộ đếm thao tác (${metric} = ${measured[metric]}).`
            : 'Dự đoán chưa khớp số thao tác đếm được; hãy đếm tay lại trên ví dụ nhỏ trước khi ngoại suy.',
        smallerExample: matchesPrediction ? null : {
            handCountable: true,
            values: [2, 4, 6, 8],
            target: 3,
            n: 4,
            bruteForcePairs: bruteForcePairSearch([2, 4, 6, 8], 3).pairsChecked,
        },
    };
}

/** Unhinted transfer variants (hint field explicitly null / absent). */
export function buildUnhintedVariants() {
    const v1Input = { values: [2, 4, 6, 8, 10, 12], target: 3 };
    const v2Input = { n: 6, edges: [[0, 1], [1, 2], [2, 3], [0, 2]], source: 0, target: 3 };
    const v3Input = { items: [[2, 10], [3, 12]], capacity: 4 };
    return [
        {
            id: 'unhinted-pair-count-n6',
            input: v1Input,
            hint: null,
            expected: {
                bruteForcePairs: bruteForcePairSearch(v1Input.values, v1Input.target).pairsChecked,
                hashLookups: hashTablePairSearch(v1Input.values, v1Input.target).tableLookups,
            },
        },
        {
            id: 'unhinted-bfs-hops',
            input: v2Input,
            hint: null,
            expected: { hops: bfsShortestHops(v2Input.n, v2Input.edges, v2Input.source, v2Input.target) },
        },
        {
            id: 'unhinted-knapsack01-vs-unbounded',
            input: v3Input,
            expected: {
                knapsack01: knapsack01(v3Input.items, v3Input.capacity),
                unboundedValue: unboundedKnapsackValue(v3Input.items, v3Input.capacity),
            },
        },
    ];
}
