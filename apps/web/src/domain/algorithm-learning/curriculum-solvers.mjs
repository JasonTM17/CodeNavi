/**
 * TC-58 — Pure reference solvers for all 32 Algorithm levels.
 * Used to compute `newVariant.expected` deterministically (never random) and
 * cross-checked offline against real public samples and testcases in audit.
 * Input and expected formats match problem.json wire format exactly.
 */

function big(v) {
    return typeof v === 'bigint' ? v : BigInt(v?.$int64 ?? v);
}
function tag64(v) {
    return { $int64: BigInt(v).toString() };
}

class MinHeap {
    constructor(less = (a, b) => a[0] < b[0]) {
        this.a = [];
        this.less = less;
    }
    get size() { return this.a.length; }
    push(item) {
        const a = this.a;
        a.push(item);
        let i = a.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (!this.less(a[i], a[p])) break;
            [a[i], a[p]] = [a[p], a[i]];
            i = p;
        }
    }
    pop() {
        const a = this.a;
        const top = a[0];
        const last = a.pop();
        if (a.length) {
            a[0] = last;
            let i = 0;
            while (true) {
                const l = 2 * i + 1;
                const r = l + 1;
                let m = i;
                if (l < a.length && this.less(a[l], a[m])) m = l;
                if (r < a.length && this.less(a[r], a[m])) m = r;
                if (m === i) break;
                [a[i], a[m]] = [a[m], a[i]];
                i = m;
            }
        }
        return top;
    }
}

function parseTree(arr) {
    if (!Array.isArray(arr) || !arr.length || arr[0] === null || arr[0] === undefined) return null;
    const root = { val: arr[0], left: null, right: null };
    const queue = [root];
    let cursor = 0;
    let index = 1;
    while (cursor < queue.length && index < arr.length) {
        const node = queue[cursor++];
        if (index < arr.length && arr[index] !== null) {
            node.left = { val: arr[index], left: null, right: null };
            queue.push(node.left);
        }
        index += 1;
        if (index < arr.length && arr[index] !== null) {
            node.right = { val: arr[index], left: null, right: null };
            queue.push(node.right);
        }
        index += 1;
    }
    return root;
}

function parseTokens(text) {
    const parts = String(text).trim() ? String(text).trim().split(/\s+/) : [];
    return parts.map((p) => BigInt(p));
}

/* stdin_stdout solvers (input string -> expected stdout string) */
function stdioWarehouse(input) {
    const t = parseTokens(input);
    const n = Number(t[0]);
    let s = 0n;
    for (let i = 1; i <= n; i++) s += t[i];
    return `${s.toString()}\n`;
}
function stdioDeliveryWindows(input) {
    const t = parseTokens(input).map(Number);
    const n = t[0] || 0;
    const pairs = [];
    for (let i = 0; i < n; i++) pairs.push([t[1 + 2 * i], t[2 + 2 * i]]);
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [];
    for (const [l, r] of pairs) {
        if (!merged.length || l > merged[merged.length - 1][1]) merged.push([l, r]);
        else if (r > merged[merged.length - 1][1]) merged[merged.length - 1][1] = r;
    }
    return `${merged.length}\n${merged.map(([l, r]) => `${l} ${r}\n`).join('')}`;
}
function stdioStationRoute(input) {
    const t = parseTokens(input).map(Number);
    const [n, m, s, target] = t;
    const adj = Array.from({ length: n }, () => []);
    for (let i = 0; i < m; i++) {
        const u = t[4 + 2 * i];
        const v = t[5 + 2 * i];
        adj[u].push(v);
        adj[v].push(u);
    }
    const dist = new Array(n).fill(-1);
    const q = [s];
    dist[s] = 0;
    for (let h = 0; h < q.length; h++) {
        const u = q[h];
        for (const v of adj[u]) {
            if (dist[v] === -1) { dist[v] = dist[u] + 1; q.push(v); }
        }
    }
    return `${dist[target]}\n`;
}
function stdioBudgetSelection(input) {
    const t = parseTokens(input).map(Number);
    const [n, B] = t;
    const dp = new Array(B + 1).fill(0);
    for (let i = 0; i < n; i++) {
        const c = t[2 + 2 * i];
        const v = t[3 + 2 * i];
        for (let b = B; b >= c; b--) dp[b] = Math.max(dp[b], dp[b - c] + v);
    }
    return `${dp[B]}\n`;
}
function stdioDijkstra(input) {
    const t = parseTokens(input);
    const [n, m, s, target] = t.map(Number);
    const adj = Array.from({ length: n }, () => []);
    for (let i = 0; i < m; i++) {
        const u = Number(t[4 + 3 * i]);
        const v = Number(t[5 + 3 * i]);
        const w = t[6 + 3 * i];
        adj[u].push([v, w]);
    }
    const dist = new Array(n).fill(null);
    const done = new Array(n).fill(false);
    const heap = new MinHeap((a, b) => a[1] < b[1]);
    dist[s] = 0n;
    heap.push([s, 0n]);
    while (heap.size) {
        const [u, d] = heap.pop();
        if (done[u]) continue;
        done[u] = true;
        if (u === target) break;
        for (const [v, w] of adj[u]) {
            const nd = d + w;
            if (dist[v] === null || nd < dist[v]) {
                dist[v] = nd;
                heap.push([v, nd]);
            }
        }
    }
    return `${dist[target] === null ? -1 : dist[target].toString()}\n`;
}

/* function solvers (args array -> expected wire value) */
function pairIndices([values, target]) {
    const seen = new Map();
    for (let i = 0; i < values.length; i++) {
        if (seen.has(target - values[i])) return [seen.get(target - values[i]), i];
        seen.set(values[i], i);
    }
    return [];
}
function longestUnique([text]) {
    const last = new Map();
    let start = 0;
    let best = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (last.has(ch) && last.get(ch) >= start) start = last.get(ch) + 1;
        last.set(ch, i);
        if (i - start + 1 > best) best = i - start + 1;
    }
    return best;
}
function mergeSorted([left, right]) {
    const out = [];
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
        if (left[i] <= right[j]) out.push(left[i++]);
        else out.push(right[j++]);
    }
    while (i < left.length) out.push(left[i++]);
    while (j < right.length) out.push(right[j++]);
    return out;
}
function firstAtLeast([values, target]) {
    const t = big(target);
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (big(values[mid]) >= t) hi = mid;
        else lo = mid + 1;
    }
    return lo < values.length ? lo : -1;
}
function groupCodes([codes]) {
    const groups = new Map();
    for (const code of codes) {
        const counts = new Array(26).fill(0);
        for (const ch of code) counts[ch.charCodeAt(0) - 97] += 1;
        const sig = counts.join(',');
        if (!groups.has(sig)) groups.set(sig, []);
        groups.get(sig).push(code);
    }
    const sorted = [...groups.values()].map((g) => g.sort());
    sorted.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return sorted;
}
function countRegions([grid]) {
    const g = grid.map((row) => [...row]);
    const h = g.length;
    const w = h ? g[0].length : 0;
    let count = 0;
    for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
            if (g[r][c] !== 1) continue;
            count += 1;
            g[r][c] = 0;
            const st = [[r, c]];
            while (st.length) {
                const [x, y] = st.pop();
                for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx >= 0 && nx < h && ny >= 0 && ny < w && g[nx][ny] === 1) {
                        g[nx][ny] = 0;
                        st.push([nx, ny]);
                    }
                }
            }
        }
    }
    return { value: count, arguments: [g] };
}
function minimumCost([grid]) {
    const h = grid.length;
    if (!h || !grid[0].length) return tag64(0);
    const w = grid[0].length;
    const dp = Array.from({ length: h }, () => new Array(w).fill(0n));
    for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
            const v = BigInt(grid[r][c]);
            if (r === 0 && c === 0) dp[r][c] = v;
            else if (r === 0) dp[r][c] = dp[r][c - 1] + v;
            else if (c === 0) dp[r][c] = dp[r - 1][c] + v;
            else dp[r][c] = (dp[r - 1][c] < dp[r][c - 1] ? dp[r - 1][c] : dp[r][c - 1]) + v;
        }
    }
    return tag64(dp[h - 1][w - 1]);
}
function validBrackets([text]) {
    const pairs = { ')': '(', ']': '[', '}': '{' };
    const st = [];
    for (const ch of text) {
        if (ch === '(' || ch === '[' || ch === '{') st.push(ch);
        else if (st.pop() !== pairs[ch]) return false;
    }
    return st.length === 0;
}
function reverseList([list]) {
    return [...list].reverse();
}
function mergeLists([left, right]) {
    return mergeSorted([left, right]);
}
function treeDepth([rootArr]) {
    const root = parseTree(rootArr);
    if (!root) return 0;
    const stack = [[root, 1]];
    let best = 0;
    while (stack.length) {
        const [node, d] = stack.pop();
        if (d > best) best = d;
        if (node.left) stack.push([node.left, d + 1]);
        if (node.right) stack.push([node.right, d + 1]);
    }
    return best;
}
function levelOrder([rootArr]) {
    const root = parseTree(rootArr);
    if (!root) return [];
    const out = [];
    let level = [root];
    while (level.length) {
        out.push(level.map((n) => n.val));
        const next = [];
        for (const n of level) {
            if (n.left) next.push(n.left);
            if (n.right) next.push(n.right);
        }
        level = next;
    }
    return out;
}
function trapWater([heights]) {
    let left = 0;
    let right = heights.length - 1;
    let leftMax = 0n;
    let rightMax = 0n;
    let total = 0n;
    while (left < right) {
        if (heights[left] < heights[right]) {
            leftMax = BigInt(heights[left]) > leftMax ? BigInt(heights[left]) : leftMax;
            total += leftMax - BigInt(heights[left]);
            left += 1;
        } else {
            rightMax = BigInt(heights[right]) > rightMax ? BigInt(heights[right]) : rightMax;
            total += rightMax - BigInt(heights[right]);
            right -= 1;
        }
    }
    return tag64(total);
}
function largestRectangle([heights]) {
    const st = [];
    let best = 0n;
    const n = heights.length;
    for (let i = 0; i <= n; i++) {
        const h = i < n ? heights[i] : 0;
        let start = i;
        while (st.length && st[st.length - 1][1] > h) {
            const [idx, height] = st.pop();
            const area = BigInt(height) * BigInt(i - idx);
            if (area > best) best = area;
            start = idx;
        }
        st.push([start, h]);
    }
    return tag64(best);
}
function editDistance([source, target]) {
    const m = target.length;
    const dp = Array.from({ length: m + 1 }, (_, j) => j);
    for (let i = 1; i <= source.length; i++) {
        let prevDiag = dp[0];
        dp[0] = i;
        for (let j = 1; j <= m; j++) {
            const tmp = dp[j];
            const cost = source[i - 1] === target[j - 1] ? 0 : 1;
            dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prevDiag + cost);
            prevDiag = tmp;
        }
    }
    return dp[m];
}
function longestIncreasing([values]) {
    const tails = [];
    for (const x of values) {
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (tails[mid] < x) lo = mid + 1;
            else hi = mid;
        }
        tails[lo] = x;
    }
    return tails.length;
}
function minCoins([coins, amount]) {
    if (amount === 0) return 0;
    const INF = amount + 1;
    const dp = new Array(amount + 1).fill(INF);
    dp[0] = 0;
    for (let s = 1; s <= amount; s++) {
        for (const c of coins) {
            if (s >= c && dp[s - c] + 1 < dp[s]) dp[s] = dp[s - c] + 1;
        }
    }
    return dp[amount] === INF ? -1 : dp[amount];
}
function courseOrder([count, prerequisites]) {
    const adj = Array.from({ length: count }, () => new Set());
    const indeg = new Array(count).fill(0);
    for (const [u, v] of prerequisites) {
        if (!adj[u].has(v)) { adj[u].add(v); indeg[v] += 1; }
    }
    const heap = new MinHeap((a, b) => a < b);
    for (let i = 0; i < count; i++) if (indeg[i] === 0) heap.push(i);
    const out = [];
    while (heap.size) {
        const u = heap.pop();
        out.push(u);
        for (const v of adj[u]) {
            indeg[v] -= 1;
            if (indeg[v] === 0) heap.push(v);
        }
    }
    return out.length === count ? out : [];
}
function minRooms([intervals]) {
    const events = [];
    for (const [s, e] of intervals) events.push([s, 1], [e, -1]);
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur = 0;
    let peak = 0;
    for (const [, d] of events) { cur += d; if (cur > peak) peak = cur; }
    return peak;
}
function canBreakWord([text, dictionary]) {
    const words = new Set(dictionary);
    const dp = new Array(text.length + 1).fill(false);
    dp[0] = true;
    for (let i = 1; i <= text.length; i++) {
        for (let j = 0; j < i; j++) {
            if (dp[j] && words.has(text.slice(j, i))) { dp[i] = true; break; }
        }
    }
    return dp[text.length];
}
function maxPathSum([rootArr]) {
    const root = parseTree(rootArr);
    let best = null;
    function dfs(node) {
        if (!node) return 0n;
        const val = BigInt(node.val);
        const l = dfs(node.left);
        const r = dfs(node.right);
        const leftGain = l > 0n ? l : 0n;
        const rightGain = r > 0n ? r : 0n;
        const through = val + leftGain + rightGain;
        if (best === null || through > best) best = through;
        const down = val + (leftGain > rightGain ? leftGain : rightGain);
        return down > 0n ? down : 0n;
    }
    dfs(root);
    return tag64(best ?? 0n);
}

/* class_sequence solvers: return array of results with leading null */
class LruCacheImpl {
    constructor(capacity) { this.capacity = capacity; this.data = new Map(); }
    put(key, value) {
        if (this.capacity === 0) return null;
        this.data.delete(key);
        this.data.set(key, value);
        if (this.data.size > this.capacity) this.data.delete(this.data.keys().next().value);
        return null;
    }
    get(key) {
        if (!this.data.has(key)) return null;
        const v = this.data.get(key);
        this.data.delete(key);
        this.data.set(key, v);
        return v;
    }
}

class MinQueueImpl {
    constructor() { this.items = []; }
    push(value) { this.items.push(value); return null; }
    pop() { return this.items.length ? this.items.shift() : null; }
    minimum() { return this.items.length ? Math.min(...this.items) : null; }
}

class WindowCounterImpl {
    constructor(width) { this.width = width; this.times = []; }
    hit(time) { this.times.push(time); return null; }
    count(time) {
        const low = time - this.width;
        let c = 0;
        for (const t of this.times) if (t > low && t <= time) c += 1;
        return c;
    }
}

class PrefixDirectoryImpl {
    constructor() { this.words = new Set(); }
    insert(word) { this.words.add(word); return null; }
    search(word) { return this.words.has(word); }
    startsWith(prefix) {
        if (prefix === '') return this.words.size > 0;
        for (const w of this.words) if (w.startsWith(prefix)) return true;
        return false;
    }
}

class NetworkClustersImpl {
    constructor(n) { this.parent = Array.from({ length: n }, (_, i) => i); this.count = n; }
    find(a) { while (this.parent[a] !== a) { this.parent[a] = this.parent[this.parent[a]]; a = this.parent[a]; } return a; }
    connect(a, b) {
        const ra = this.find(a);
        const rb = this.find(b);
        if (ra === rb) return false;
        this.parent[rb] = ra;
        this.count -= 1;
        return true;
    }
    connected(a, b) { return this.find(a) === this.find(b); }
    components() { return this.count; }
}

class TokenBucketImpl {
    constructor(capacity, rate) {
        this.capacity = big(capacity);
        this.rate = big(rate);
        this.tokens = this.capacity;
        this.last = null;
    }
    allow(timestampSec, cost) {
        const t = big(timestampSec);
        const c = big(cost);
        if (this.last !== null) {
            const refilled = this.tokens + (t - this.last) * this.rate;
            this.tokens = refilled > this.capacity ? this.capacity : refilled;
        }
        this.last = t;
        if (this.tokens >= c) { this.tokens -= c; return true; }
        return false;
    }
    available() { return this.tokens; }
}

function solveLru(input) {
    const inst = new LruCacheImpl(input.arguments[0][0]);
    const out = [null];
    for (let k = 1; k < input.operations.length; k++) {
        const args = input.arguments[k];
        out.push(input.operations[k] === 'put' ? inst.put(args[0], args[1]) : inst.get(args[0]));
    }
    return out;
}
function solveMinQueue(input) {
    const inst = new MinQueueImpl();
    const out = [null];
    for (let k = 1; k < input.operations.length; k++) {
        const args = input.arguments[k];
        out.push(input.operations[k] === 'push' ? inst.push(args[0]) : input.operations[k] === 'pop' ? inst.pop() : inst.minimum());
    }
    return out;
}
function solveWindowCounter(input) {
    const inst = new WindowCounterImpl(input.arguments[0][0]);
    const out = [null];
    for (let k = 1; k < input.operations.length; k++) {
        out.push(input.operations[k] === 'hit' ? inst.hit(input.arguments[k][0]) : inst.count(input.arguments[k][0]));
    }
    return out;
}
function solvePrefixDirectory(input) {
    const inst = new PrefixDirectoryImpl();
    const out = [null];
    for (let k = 1; k < input.operations.length; k++) {
        const m = input.operations[k];
        out.push(m === 'insert' ? inst.insert(input.arguments[k][0]) : m === 'search' ? inst.search(input.arguments[k][0]) : inst.startsWith(input.arguments[k][0]));
    }
    return out;
}
function solveNetworkClusters(input) {
    const inst = new NetworkClustersImpl(input.arguments[0][0]);
    const out = [null];
    for (let k = 1; k < input.operations.length; k++) {
        const m = input.operations[k];
        const a = input.arguments[k];
        out.push(m === 'connect' ? inst.connect(a[0], a[1]) : m === 'connected' ? inst.connected(a[0], a[1]) : inst.components());
    }
    return out;
}
function solveTokenBucket(input) {
    const inst = new TokenBucketImpl(input.arguments[0][0], input.arguments[0][1]);
    const out = [null];
    for (let k = 1; k < input.operations.length; k++) {
        if (input.operations[k] === 'allow') out.push(inst.allow(input.arguments[k][0], input.arguments[k][1]));
        else out.push(tag64(inst.available()));
    }
    return out;
}
export const VARIANT_SOLVERS = Object.freeze({
    1: stdioWarehouse,
    2: stdioDeliveryWindows,
    3: stdioStationRoute,
    4: stdioBudgetSelection,
    5: pairIndices,
    6: longestUnique,
    7: mergeSorted,
    8: firstAtLeast,
    9: groupCodes,
    10: countRegions,
    11: minimumCost,
    12: validBrackets,
    13: reverseList,
    14: mergeLists,
    15: treeDepth,
    16: levelOrder,
    17: solveLru,
    18: solveMinQueue,
    19: solveWindowCounter,
    20: solvePrefixDirectory,
    68: trapWater,
    69: largestRectangle,
    70: editDistance,
    71: longestIncreasing,
    72: minCoins,
    73: courseOrder,
    74: stdioDijkstra,
    75: minRooms,
    76: canBreakWord,
    77: solveNetworkClusters,
    78: solveTokenBucket,
    79: maxPathSum,
});

export function solveLevelVariant(levelId, input) {
    const solver = VARIANT_SOLVERS[Number(levelId)];
    if (!solver) throw new Error(`No reference solver for level ${levelId}`);
    return solver(structuredClone(input));
}

function classSeqInput(className, ctorArgs, calls) {
    return {
        operations: [className, ...calls.map(([name]) => name)],
        arguments: [ctorArgs, ...calls.map(([, args]) => args)],
    };
}

/**
 * Deterministic fresh variant input per level (parameter-perturbed from public
 * sample structure, never copied from testcases). `salt` >= 1 lets caller skip
 * accidental collisions with any existing sample/testcase input.
 */
export function newVariantInputForLevel(levelId, salt = 1) {
    const s = Number(salt) || 1;
    switch (Number(levelId)) {
        case 1: {
            const arr = [s + 11, -9, 3 * s + 4, 0, -2 * s];
            return `${arr.length}\n${arr.join(' ')}\n`;
        }
        case 2: {
            const b = 13 + s * 7;
            const rows = [[b, b + 3], [b + 3, b + 8], [b + 30, b + 34], [b + 31, b + 31]];
            return `${rows.length}\n${rows.map(([l, r]) => `${l} ${r}`).join('\n')}\n`;
        }
        case 3: {
            const edges = [[0, 1], [1, 2], [2, 6], [0, 3], [3, 4], [4, 5]];
            return `7 ${edges.length} 0 6\n${edges.map(([u, v]) => `${u} ${v}`).join('\n')}\n`;
        }
        case 4: {
            const B = 9 + s;
            const items = [[2, 5], [3, 8], [4, 11], [5, 14]];
            return `${items.length} ${B}\n${items.map(([c, v]) => `${c} ${v}`).join('\n')}\n`;
        }
        case 5: {
            const values = [5 + s, 12 + 2 * s, 31, 44, 3 + s];
            return [values, values[1] + values[3]];
        }
        case 6:
            return [`z${'q'.repeat(2 + s)}mnzk`];
        case 7:
            return [[1 + s, 4, 4, 12], [2, 4, 9 + s, 15]];
        case 8: {
            const vals = [10 + s, 25, 25, 40 + s, 60];
            return [vals.map((v) => tag64(v)), tag64(25)];
        }
        case 9:
            return [[`ab${'c'.repeat(s)}`, `ba${'c'.repeat(s)}`, 'zz', 'xy', 'yx', 'zz']];
        case 10: {
            const g = [[1, 1, 0, 0], [0, 1, 0, 1], [1, 0, 0, 1], [1, 0, 0, 0]];
            g[0][3] = s % 2;
            return [g];
        }
        case 11:
            return [[[2 + s, 5, 1], [4, 3 + s, 8], [1, 7, 2]]];
        case 12:
            return [`({${'[]'.repeat(s)}})()`];
        case 13:
            return [[s + 3, 8, 13, 21]];
        case 14:
            return [[2, 6 + s, 6 + s], [1, 6, 10]];
        case 15:
            return [[7, 3 + s, 19, 1, 5, null, 21]];
        case 16:
            return [[12, 6 + s, 20, 2, 9, 15, 25]];
        case 17:
            return classSeqInput('BoundedCache', [2], [
                ['put', [10 + s, 100]], ['put', [20, 200]], ['get', [10 + s]], ['put', [30, 300]], ['get', [20]], ['get', [10 + s]],
            ]);
        case 18:
            return classSeqInput('MinQueue', [], [
                ['push', [14 + s]], ['push', [7]], ['minimum', []], ['pop', []], ['minimum', []], ['pop', []], ['minimum', []],
            ]);
        case 19:
            return classSeqInput('WindowCounter', [5 + s], [
                ['hit', [10]], ['hit', [12]], ['count', [15]], ['hit', [16]], ['count', [18]],
            ]);
        case 20:
            return classSeqInput('PrefixDirectory', [], [
                ['insert', [`al${'p'.repeat(s)}`]], ['search', [`al`]], ['startsWith', [`al`]], ['startsWith', ['']], ['insert', [`al`]], ['search', [`al`]],
            ]);
        case 68:
            return [[4, 0, 3 + s, 5, 1, 6]];
        case 69:
            return [[3, 2 + s, 5, 6, 1, 4]];
        case 70:
            return [`k${'a'.repeat(s)}rm`, 'karmine'];
        case 71:
            return [[12 + s, 3, 9, 5, 15, 11, 7]];
        case 72:
            return [[1, 3, 4], 6 + s];
        case 73:
            return [5, [[0, 2], [1, 2], [3, 4]]];
        case 74: {
            const base = 1_000_000_000 + s * 10_000;
            const edges = [[0, 1, base], [1, 3, base], [0, 2, 25], [2, 3, 40]];
            return `4 ${edges.length} 0 3\n${edges.map(([u, v, w]) => `${u} ${v} ${w}`).join('\n')}\n`;
        }
        case 75:
            return [[[2 + s, 7], [7, 11], [4, 6], [9, 12]]];
        case 76:
            return [`planet${'x'.repeat(s)}`, ['plane', 'planet', 'x', 'net']];
        case 77:
            return classSeqInput('NetworkClusters', [6], [
                ['connect', [0, 1]], ['connect', [1, 2]], ['connect', [3, 4]], ['connect', [2, 0]], ['connected', [0, 3]], ['components', []],
            ]);
        case 78:
            return classSeqInput('TokenBucket', [tag64(20 + s), tag64(3)], [
                ['allow', [tag64(50), tag64(12)]], ['available', []], ['allow', [tag64(54), tag64(15)]], ['available', []],
            ]);
        case 79:
            return [[-6 - s, 9, 20, null, null, 15, 7]];
        default:
            throw new Error(`Unsupported levelId ${levelId}`);
    }
}
