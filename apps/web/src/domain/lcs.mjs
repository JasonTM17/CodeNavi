/**
 * Shared pure Longest Common Subsequence (LCS) line-diff operations (U17.B.1).
 *
 * Browser-safe and dependency free: no Node built-ins, no DOM, no imports and
 * no side effects on import. Callers pass two ALREADY BOUNDED sequences (plain
 * arrays of line strings, or comparable tokens) and own their product-specific
 * policies:
 *  - public sample diff (`components/diff-view.mjs`) caps each side before
 *    calling and flags truncation;
 *  - history diff (`domain/ide-history.mjs`) refuses inputs over its line cap
 *    with `DIFF_TOO_LARGE` before calling.
 *
 * This helper additionally refuses any pair whose DP table would exceed
 * `maxCells` BEFORE allocating the `Uint32Array` table, so a direct caller can
 * never trigger an unbounded allocation either.
 */

/** Default DP cell budget: 8 Mi cells (32 MiB for Uint32Array), 2x history's 2000x2000. */
export const LCS_MAX_CELLS = 8388608;

/** Error code thrown when the LCS table would exceed the configured budget. */
export const LCS_TOO_LARGE = 'LCS_TOO_LARGE';

/**
 * Compute deterministic LCS edit operations over two already bounded sequences.
 *
 * Signature: `computeLcsOps(a, b, { maxCells } = {})` → `Array<{
 *   type: 'equal' | 'delete' | 'insert',
 *   aIndex: number | null,
 *   bIndex: number | null,
 * }>` ordered from the start to the end of both sequences.
 *
 * Index semantics:
 *  - `equal`: `aIndex` and `bIndex` are both 0-based indices into `a` and `b`
 *    (guaranteed `a[aIndex] === b[bIndex]`).
 *  - `delete`: consumes `a[aIndex]` (`bIndex === null`).
 *  - `insert`: consumes `b[bIndex]` (`aIndex === null`).
 *
 * Tie-break: when LCS lengths are tied (`dp[i+1][j] >= dp[i][j+1]`), `delete`
 * is emitted before `insert` — identical to the historical behaviour of both
 * callers.
 *
 * Guard before allocation: if `(n + 1) * (m + 1) > maxCells` (default
 * `LCS_MAX_CELLS`), throws a `RangeError` with `code === LCS_TOO_LARGE` and
 * `{ leftLength, rightLength, maxCells }` fields BEFORE allocating the table.
 */
export function computeLcsOps(a, b, { maxCells = LCS_MAX_CELLS } = {}) {
    if (!Array.isArray(a) || !Array.isArray(b)) {
        const error = new TypeError('computeLcsOps expects two arrays');
        error.code = 'INVALID_SEQUENCE';
        throw error;
    }
    if (!Number.isSafeInteger(maxCells) || maxCells < 1) {
        throw new RangeError('maxCells must be a positive safe integer');
    }
    const n = a.length;
    const m = b.length;
    // Overflow-safe (n + 1) * (m + 1) > maxCells without multiplying first.
    if (n + 1 > Math.floor(maxCells / (m + 1))) {
        const error = new RangeError('LCS cell budget exceeded before allocation');
        error.code = LCS_TOO_LARGE;
        error.leftLength = n;
        error.rightLength = m;
        error.maxCells = maxCells;
        throw error;
    }

    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i * stride + j] =
                a[i] === b[j]
                    ? dp[(i + 1) * stride + j + 1] + 1
                    : Math.max(dp[(i + 1) * stride + j], dp[i * stride + j + 1]);
        }
    }

    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            ops.push({ type: 'equal', aIndex: i, bIndex: j });
            i += 1;
            j += 1;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
            ops.push({ type: 'delete', aIndex: i, bIndex: null });
            i += 1;
        } else {
            ops.push({ type: 'insert', aIndex: null, bIndex: j });
            j += 1;
        }
    }
    while (i < n) {
        ops.push({ type: 'delete', aIndex: i, bIndex: null });
        i += 1;
    }
    while (j < m) {
        ops.push({ type: 'insert', aIndex: null, bIndex: j });
        j += 1;
    }
    return ops;
}
