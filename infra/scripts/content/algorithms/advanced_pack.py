"""Twelve additional senior/hard algorithm problems for CodeNavi (21..32).

Every reference solution is written cleanly for python, javascript, cpp, and java
and is verified end-to-end by tests/algorithm/reference-exec.test.ts (python + js)
as well as schema/harness checks in tests/algorithm/catalog.test.ts.
"""


def register_advanced_problems(*, A, T, I64, P, function, stdio, class_problem):
    # 21. Trapping Rain Water (Hard — two pointers O(n), O(1) space)
    function(
        '21-trapping-rainwater',
        'Lượng nước mưa giữ lại',
        'trapWater',
        [P('heights', A('int32'))],
        'int64',
        'Cho dãy độ cao cột không âm có chiều rộng 1. Tính tổng lượng nước mưa có thể đọng lại giữa các cột sau khi mưa. '
        'Lưu ý tổng có thể vượt phạm vi int32.\n\n'
        '**Giới hạn:** 0 ≤ n ≤ 100000; 0 ≤ heights[i] ≤ 10⁹.',
        'Dùng hai con trỏ l, r cùng leftMax, rightMax. Phía có biên thấp hơn quyết định mực nước tại vị trí đó trong O(1). '
        'Độ phức tạp thời gian O(n), bộ nhớ phụ O(1). Mutant cộng âm hoặc dùng sai biên bị loại bởi các ca tăng dần, thung lũng và số lớn.',
        ['two-pointers', 'monotonic-stack', 'int64', 'hard'],
        [
            ([[0, 1, 0, 2, 1, 0, 1, 3, 2, 1, 2, 1]], I64(6)),
            ([[]], I64(0)),
            ([[5]], I64(0)),
            ([[1, 2, 3, 4, 5]], I64(0)),
            ([[5, 4, 3, 2, 1]], I64(0)),
            ([[4, 2, 0, 3, 2, 5]], I64(9)),
            ([[3, 3, 3, 3]], I64(0)),
            ([[1000000000, 0, 1000000000, 0, 1000000000]], I64(2000000000)),
        ],
        {
            'python': (
                'l, r = 0, len(heights) - 1\n'
                'lm = rm = 0\n'
                'total = 0\n'
                'while l < r:\n'
                '    if heights[l] <= heights[r]:\n'
                '        if heights[l] >= lm:\n'
                '            lm = heights[l]\n'
                '        else:\n'
                '            total += lm - heights[l]\n'
                '        l += 1\n'
                '    else:\n'
                '        if heights[r] >= rm:\n'
                '            rm = heights[r]\n'
                '        else:\n'
                '            total += rm - heights[r]\n'
                '        r -= 1\n'
                'return total'
            ),
            'javascript': (
                'let l = 0, r = heights.length - 1;\n'
                'let lm = 0n, rm = 0n, total = 0n;\n'
                'while (l < r) {\n'
                '  const hl = BigInt(heights[l]), hr = BigInt(heights[r]);\n'
                '  if (hl <= hr) {\n'
                '    if (hl >= lm) lm = hl; else total += lm - hl;\n'
                '    l++;\n'
                '  } else {\n'
                '    if (hr >= rm) rm = hr; else total += rm - hr;\n'
                '    r--;\n'
                '  }\n'
                '}\n'
                'return total;'
            ),
            'cpp': (
                'int l = 0, r = (int)heights.size() - 1;\n'
                'long long lm = 0, rm = 0, total = 0;\n'
                'while (l < r) {\n'
                '  if (heights[l] <= heights[r]) {\n'
                '    if (heights[l] >= lm) lm = heights[l];\n'
                '    else total += lm - heights[l];\n'
                '    l++;\n'
                '  } else {\n'
                '    if (heights[r] >= rm) rm = heights[r];\n'
                '    else total += rm - heights[r];\n'
                '    r--;\n'
                '  }\n'
                '}\n'
                'return total;'
            ),
            'java': (
                'int l = 0, r = heights.size() - 1;\n'
                'long lm = 0, rm = 0, total = 0;\n'
                'while (l < r) {\n'
                '  long hl = heights.get(l), hr = heights.get(r);\n'
                '  if (hl <= hr) {\n'
                '    if (hl >= lm) lm = hl; else total += lm - hl;\n'
                '    l++;\n'
                '  } else {\n'
                '    if (hr >= rm) rm = hr; else total += rm - hr;\n'
                '    r--;\n'
                '  }\n'
                '}\n'
                'return total;'
            ),
        },
        difficulty='hard',
    )

    # 22. Largest Rectangle in Histogram (Hard — monotonic stack + int64)
    function(
        '22-largest-histogram',
        'Hình chữ nhật lớn nhất trong biểu đồ cột',
        'largestRectangle',
        [P('heights', A('int32'))],
        'int64',
        'Cho biểu đồ gồm n cột liên tiếp độ rộng 1 và chiều cao heights[i] ≥ 0. '
        'Tìm diện tích hình chữ nhật lớn nhất nằm gọn trong biểu đồ. Kết quả trả về int64.\n\n'
        '**Giới hạn:** 0 ≤ n ≤ 100000; 0 ≤ heights[i] ≤ 10⁹.',
        'Duy trì stack đơn điệu tăng của chỉ số cột. Khi gặp cột thấp hơn (hoặc sentinel 0 ở cuối), '
        'pop cột đỉnh và tính diện tích với chiều rộng kéo dài đến phần tử trước đó trong stack. '
        'O(n) thời gian, O(n) bộ nhớ.',
        ['monotonic-stack', 'stack', 'int64', 'hard'],
        [
            ([[2, 1, 5, 6, 2, 3]], I64(10)),
            ([[]], I64(0)),
            ([[0, 0, 0]], I64(0)),
            ([[7]], I64(7)),
            ([[2, 4]], I64(4)),
            ([[1, 2, 3, 4, 5]], I64(9)),
            ([[5, 4, 3, 2, 1]], I64(9)),
            ([[1000000000, 1000000000, 1000000000]], I64(3000000000)),
        ],
        {
            'python': (
                'stack = []\n'
                'best = 0\n'
                'for i in range(len(heights) + 1):\n'
                '    cur = heights[i] if i < len(heights) else 0\n'
                '    while stack and heights[stack[-1]] > cur:\n'
                '        h = heights[stack.pop()]\n'
                '        w = i if not stack else i - stack[-1] - 1\n'
                '        area = h * w\n'
                '        if area > best:\n'
                '            best = area\n'
                '    stack.append(i)\n'
                'return best'
            ),
            'javascript': (
                'const st = [];\n'
                'let best = 0n;\n'
                'for (let i = 0; i <= heights.length; i++) {\n'
                '  const cur = i < heights.length ? heights[i] : 0;\n'
                '  while (st.length && heights[st[st.length - 1]] > cur) {\n'
                '    const h = BigInt(heights[st.pop()]);\n'
                '    const w = BigInt(st.length ? i - st[st.length - 1] - 1 : i);\n'
                '    const area = h * w;\n'
                '    if (area > best) best = area;\n'
                '  }\n'
                '  st.push(i);\n'
                '}\n'
                'return best;'
            ),
            'cpp': (
                'vector<int> st;\n'
                'long long best = 0;\n'
                'int n = (int)heights.size();\n'
                'for (int i = 0; i <= n; i++) {\n'
                '  int cur = i < n ? heights[i] : 0;\n'
                '  while (!st.empty() && heights[st.back()] > cur) {\n'
                '    long long h = heights[st.back()]; st.pop_back();\n'
                '    long long w = st.empty() ? i : i - st.back() - 1;\n'
                '    best = max(best, h * w);\n'
                '  }\n'
                '  st.push_back(i);\n'
                '}\n'
                'return best;'
            ),
            'java': (
                'ArrayDeque<Integer> st = new ArrayDeque<>();\n'
                'long best = 0;\n'
                'int n = heights.size();\n'
                'for (int i = 0; i <= n; i++) {\n'
                '  int cur = i < n ? heights.get(i) : 0;\n'
                '  while (!st.isEmpty() && heights.get(st.peek()) > cur) {\n'
                '    long h = heights.get(st.pop());\n'
                '    long w = st.isEmpty() ? i : i - st.peek() - 1;\n'
                '    best = Math.max(best, h * w);\n'
                '  }\n'
                '  st.push(i);\n'
                '}\n'
                'return best;'
            ),
        },
        difficulty='hard',
    )

    # 23. Edit Distance (Hard — Levenshtein DP O(min(n,m)) space)
    function(
        '23-edit-distance',
        'Khoảng cách chỉnh sửa Levenshtein',
        'editDistance',
        [P('source', 'string'), P('target', 'string')],
        'int32',
        'Tính số thao tác ít nhất (chèn 1 ký tự, xóa 1 ký tự, hoặc thay 1 ký tự) để biến chuỗi source thành target. '
        'Chuỗi chỉ gồm ký tự ASCII in được, phân biệt hoa thường.\n\n'
        '**Giới hạn:** 0 ≤ |source|, |target| ≤ 500.',
        'Quy hoạch động dp[i][j] là chi phí biến tiền tố độ dài i của source thành j của target. '
        'Tối ưu bộ nhớ còn 1 hàng O(m), thời gian O(n×m).',
        ['dynamic-programming', 'string', 'hard'],
        [
            (['horse', 'ros'], 3),
            (['intention', 'execution'], 5),
            (['', ''], 0),
            (['', 'abcde'], 5),
            (['abc', ''], 3),
            (['same', 'same'], 0),
            (['AbC', 'abc'], 2),
        ],
        {
            'python': (
                'm = len(target)\n'
                'dp = list(range(m + 1))\n'
                'for i, a in enumerate(source, 1):\n'
                '    prev = dp[0]\n'
                '    dp[0] = i\n'
                '    for j, b in enumerate(target, 1):\n'
                '        saved = dp[j]\n'
                '        if a == b:\n'
                '            dp[j] = prev\n'
                '        else:\n'
                '            dp[j] = 1 + min(prev, dp[j], dp[j - 1])\n'
                '        prev = saved\n'
                'return dp[m]'
            ),
            'javascript': (
                'const m = target.length;\n'
                'const dp = Array.from({ length: m + 1 }, (_, j) => j);\n'
                'for (let i = 1; i <= source.length; i++) {\n'
                '  let prev = dp[0];\n'
                '  dp[0] = i;\n'
                '  for (let j = 1; j <= m; j++) {\n'
                '    const saved = dp[j];\n'
                '    dp[j] = source[i - 1] === target[j - 1]\n'
                '      ? prev\n'
                '      : 1 + Math.min(prev, dp[j], dp[j - 1]);\n'
                '    prev = saved;\n'
                '  }\n'
                '}\n'
                'return dp[m];'
            ),
            'cpp': (
                'int m = (int)target.size();\n'
                'vector<int> dp(m + 1);\n'
                'for (int j = 0; j <= m; j++) dp[j] = j;\n'
                'for (int i = 1; i <= (int)source.size(); i++) {\n'
                '  int prev = dp[0];\n'
                '  dp[0] = i;\n'
                '  for (int j = 1; j <= m; j++) {\n'
                '    int saved = dp[j];\n'
                '    if (source[i - 1] == target[j - 1]) dp[j] = prev;\n'
                '    else dp[j] = 1 + min({prev, dp[j], dp[j - 1]});\n'
                '    prev = saved;\n'
                '  }\n'
                '}\n'
                'return dp[m];'
            ),
            'java': (
                'int m = target.length();\n'
                'int[] dp = new int[m + 1];\n'
                'for (int j = 0; j <= m; j++) dp[j] = j;\n'
                'for (int i = 1; i <= source.length(); i++) {\n'
                '  int prev = dp[0];\n'
                '  dp[0] = i;\n'
                '  for (int j = 1; j <= m; j++) {\n'
                '    int saved = dp[j];\n'
                '    if (source.charAt(i - 1) == target.charAt(j - 1)) dp[j] = prev;\n'
                '    else dp[j] = 1 + Math.min(prev, Math.min(dp[j], dp[j - 1]));\n'
                '    prev = saved;\n'
                '  }\n'
                '}\n'
                'return dp[m];'
            ),
        },
        difficulty='hard',
    )

    # 24. Longest Increasing Subsequence (Medium/Hard — patience sorting O(n log n))
    function(
        '24-lis-length',
        'Dãy con tăng nghiêm ngặt dài nhất',
        'longestIncreasing',
        [P('values', A('int32'))],
        'int32',
        'Tìm độ dài dãy con (không nhất thiết liên tiếp) tăng nghiêm ngặt dài nhất trong values. '
        'Hai phần tử bằng nhau KHÔNG được tính là tăng nghiêm ngặt.\n\n'
        '**Giới hạn:** 0 ≤ n ≤ 100000; values[i] thuộc int32.',
        'Duy trì mảng tails[k] là giá trị kết thúc nhỏ nhất của dãy tăng độ dài k+1. '
        'Dùng lower_bound (>= x) để giữ tính tăng nghiêm ngặt. Độ phức tạp O(n log n), bộ nhớ O(n).',
        ['binary-search', 'dynamic-programming', 'patience-sorting'],
        [
            ([[10, 9, 2, 5, 3, 7, 101, 18]], 4),
            ([[]], 0),
            ([[7, 7, 7, 7]], 1),
            ([[5, 4, 3, 2, 1]], 1),
            ([[-10, -5, -8, -3, 0, -1, 4]], 5),
            ([[0, 1, 0, 3, 2, 3]], 4),
            ([[1, 2, 3, 4, 5, 6]], 6),
        ],
        {
            'python': (
                'from bisect import bisect_left\n'
                'tails = []\n'
                'for v in values:\n'
                '    idx = bisect_left(tails, v)\n'
                '    if idx == len(tails):\n'
                '        tails.append(v)\n'
                '    else:\n'
                '        tails[idx] = v\n'
                'return len(tails)'
            ),
            'javascript': (
                'const tails = [];\n'
                'for (const v of values) {\n'
                '  let lo = 0, hi = tails.length;\n'
                '  while (lo < hi) {\n'
                '    const mid = (lo + hi) >> 1;\n'
                '    if (tails[mid] < v) lo = mid + 1; else hi = mid;\n'
                '  }\n'
                '  tails[lo] = v;\n'
                '}\n'
                'return tails.length;'
            ),
            'cpp': (
                'vector<int> tails;\n'
                'for (int v : values) {\n'
                '  auto it = lower_bound(tails.begin(), tails.end(), v);\n'
                '  if (it == tails.end()) tails.push_back(v);\n'
                '  else *it = v;\n'
                '}\n'
                'return (int)tails.size();'
            ),
            'java': (
                'List<Integer> tails = new ArrayList<>();\n'
                'for (int v : values) {\n'
                '  int lo = 0, hi = tails.size();\n'
                '  while (lo < hi) {\n'
                '    int mid = (lo + hi) >>> 1;\n'
                '    if (tails.get(mid) < v) lo = mid + 1; else hi = mid;\n'
                '  }\n'
                '  if (lo == tails.size()) tails.add(v);\n'
                '  else tails.set(lo, v);\n'
                '}\n'
                'return tails.size();'
            ),
        },
        difficulty='medium',
    )

    # 25. Minimum Coin Change (Medium — unbounded DP, catches greedy trap)
    function(
        '25-coin-change-min',
        'Số đồng xu ít nhất để đạt mục tiêu',
        'minCoins',
        [P('coins', A('int32')), P('amount', 'int32')],
        'int32',
        'Cho các mệnh giá đồng xu dương coins (số lượng mỗi mệnh giá vô hạn) và số tiền mục tiêu amount ≥ 0. '
        'Trả số đồng xu ít nhất để tạo đúng amount, hoặc −1 nếu không thể.\n\n'
        '**Giới hạn:** 0 ≤ |coins| ≤ 100; 1 ≤ coins[i] ≤ 10000; 0 ≤ amount ≤ 20000.',
        'Quy hoạch động bottom-up: dp[a] = min(dp[a], dp[a - c] + 1). '
        'Greedy thất bại ở các bộ như [1,3,4], target=6 (greedy chọn 4+1+1=3 trong khi tối ưu là 3+3=2). O(|coins| × amount).',
        ['dynamic-programming', 'unbounded-knapsack'],
        [
            ([[1, 2, 5], 11], 3),
            ([[1, 3, 4], 6], 2),
            ([[2], 3], -1),
            ([[5, 10], 0], 0),
            ([[], 0], 0),
            ([[], 5], -1),
            ([[3, 7, 11], 29], 3),
        ],
        {
            'python': (
                'inf = amount + 1\n'
                'dp = [inf] * (amount + 1)\n'
                'dp[0] = 0\n'
                'for c in coins:\n'
                '    for a in range(c, amount + 1):\n'
                '        if dp[a - c] + 1 < dp[a]:\n'
                '            dp[a] = dp[a - c] + 1\n'
                'return dp[amount] if dp[amount] <= amount else -1'
            ),
            'javascript': (
                'const inf = amount + 1;\n'
                'const dp = Array(amount + 1).fill(inf);\n'
                'dp[0] = 0;\n'
                'for (const c of coins) {\n'
                '  for (let a = c; a <= amount; a++) {\n'
                '    if (dp[a - c] + 1 < dp[a]) dp[a] = dp[a - c] + 1;\n'
                '  }\n'
                '}\n'
                'return dp[amount] <= amount ? dp[amount] : -1;'
            ),
            'cpp': (
                'int inf = amount + 1;\n'
                'vector<int> dp(amount + 1, inf);\n'
                'dp[0] = 0;\n'
                'for (int c : coins) {\n'
                '  for (int a = c; a <= amount; a++) {\n'
                '    dp[a] = min(dp[a], dp[a - c] + 1);\n'
                '  }\n'
                '}\n'
                'return dp[amount] <= amount ? dp[amount] : -1;'
            ),
            'java': (
                'int inf = amount + 1;\n'
                'int[] dp = new int[amount + 1];\n'
                'Arrays.fill(dp, inf);\n'
                'dp[0] = 0;\n'
                'for (int c : coins) {\n'
                '  for (int a = c; a <= amount; a++) {\n'
                '    dp[a] = Math.min(dp[a], dp[a - c] + 1);\n'
                '  }\n'
                '}\n'
                'return dp[amount] <= amount ? dp[amount] : -1;'
            ),
        },
        difficulty='medium',
    )

    # 26. Lexicographically Smallest Topological Order (Medium — Kahn + min-heap)
    function(
        '26-course-schedule-order',
        'Thứ tự học môn có thứ tự từ điển nhỏ nhất',
        'courseOrder',
        [P('count', 'int32'), P('prerequisites', A(A('int32')))],
        A('int32'),
        'Có count môn học đánh số 0..count−1. Mỗi cặp [u, v] trong prerequisites nghĩa là phải hoàn thành u trước khi học v. '
        'Trả thứ tự học hợp lệ có thứ tự từ điển nhỏ nhất; nếu có chu trình (hoặc tự phụ thuộc) trả mảng rỗng [].\n\n'
        '**Giới hạn:** 0 ≤ count ≤ 5000; 0 ≤ |prerequisites| ≤ 20000. Cho phép cạnh trùng.',
        'Dùng thuật toán Kahn với min-heap thay cho queue thường để luôn lấy môn chỉ số nhỏ nhất có indegree = 0. '
        'Nếu số môn lấy ra < count thì tồn tại chu trình. O((V+E) log V).',
        ['graph', 'topological-sort', 'heap'],
        [
            ([4, [[0, 1], [0, 2], [1, 3], [2, 3]]], [0, 1, 2, 3]),
            ([3, [[2, 0], [1, 0]]], [1, 2, 0]),
            ([2, [[0, 1], [1, 0]]], []),
            ([2, [[0, 0]]], []),
            ([3, []], [0, 1, 2]),
            ([0, []], []),
            ([4, [[0, 2], [0, 2], [3, 1]]], [0, 2, 3, 1]),
        ],
        {
            'python': (
                'import heapq\n'
                'g = [[] for _ in range(count)]\n'
                'indeg = [0] * count\n'
                'for u, v in prerequisites:\n'
                '    g[u].append(v)\n'
                '    indeg[v] += 1\n'
                'pq = [i for i in range(count) if indeg[i] == 0]\n'
                'heapq.heapify(pq)\n'
                'order = []\n'
                'while pq:\n'
                '    u = heapq.heappop(pq)\n'
                '    order.append(u)\n'
                '    for v in g[u]:\n'
                '        indeg[v] -= 1\n'
                '        if indeg[v] == 0:\n'
                '            heapq.heappush(pq, v)\n'
                'return order if len(order) == count else []'
            ),
            'javascript': (
                'const g = Array.from({ length: count }, () => []);\n'
                'const indeg = Array(count).fill(0);\n'
                'for (const [u, v] of prerequisites) { g[u].push(v); indeg[v]++; }\n'
                'const heap = [];\n'
                'const push = (x) => {\n'
                '  heap.push(x);\n'
                '  let i = heap.length - 1;\n'
                '  while (i > 0) {\n'
                '    const p = (i - 1) >> 1;\n'
                '    if (heap[p] <= heap[i]) break;\n'
                '    [heap[p], heap[i]] = [heap[i], heap[p]]; i = p;\n'
                '  }\n'
                '};\n'
                'const pop = () => {\n'
                '  const top = heap[0], last = heap.pop();\n'
                '  if (heap.length) {\n'
                '    heap[0] = last;\n'
                '    let i = 0;\n'
                '    for (;;) {\n'
                '      let s = i, l = 2 * i + 1, r = 2 * i + 2;\n'
                '      if (l < heap.length && heap[l] < heap[s]) s = l;\n'
                '      if (r < heap.length && heap[r] < heap[s]) s = r;\n'
                '      if (s === i) break;\n'
                '      [heap[i], heap[s]] = [heap[s], heap[i]]; i = s;\n'
                '    }\n'
                '  }\n'
                '  return top;\n'
                '};\n'
                'for (let i = 0; i < count; i++) if (indeg[i] === 0) push(i);\n'
                'const order = [];\n'
                'while (heap.length) {\n'
                '  const u = pop();\n'
                '  order.push(u);\n'
                '  for (const v of g[u]) { indeg[v]--; if (indeg[v] === 0) push(v); }\n'
                '}\n'
                'return order.length === count ? order : [];'
            ),
            'cpp': (
                'vector<vector<int>> g(count);\n'
                'vector<int> indeg(count, 0);\n'
                'for (auto& e : prerequisites) { g[e[0]].push_back(e[1]); indeg[e[1]]++; }\n'
                'priority_queue<int, vector<int>, greater<int>> pq;\n'
                'for (int i = 0; i < count; i++) if (indeg[i] == 0) pq.push(i);\n'
                'vector<int> order;\n'
                'while (!pq.empty()) {\n'
                '  int u = pq.top(); pq.pop();\n'
                '  order.push_back(u);\n'
                '  for (int v : g[u]) if (--indeg[v] == 0) pq.push(v);\n'
                '}\n'
                'return (int)order.size() == count ? order : vector<int>{};'
            ),
            'java': (
                'List<List<Integer>> g = new ArrayList<>();\n'
                'for (int i = 0; i < count; i++) g.add(new ArrayList<>());\n'
                'int[] indeg = new int[count];\n'
                'for (List<Integer> e : prerequisites) { g.get(e.get(0)).add(e.get(1)); indeg[e.get(1)]++; }\n'
                'PriorityQueue<Integer> pq = new PriorityQueue<>();\n'
                'for (int i = 0; i < count; i++) if (indeg[i] == 0) pq.add(i);\n'
                'List<Integer> order = new ArrayList<>();\n'
                'while (!pq.isEmpty()) {\n'
                '  int u = pq.remove();\n'
                '  order.add(u);\n'
                '  for (int v : g.get(u)) if (--indeg[v] == 0) pq.add(v);\n'
                '}\n'
                'return order.size() == count ? order : new ArrayList<>();'
            ),
        },
        difficulty='medium',
        cpp_headers=('queue',),
    )

    # 27. Dijkstra Shortest Latency (Hard — stdin/stdout, int64 weights, parallel/zero edges)
    stdio_starters = {
        'python': 'import sys\n\ndef solve():\n    # Read n m s t followed by m edges u v w.\n    pass\n\nif __name__ == "__main__":\n    solve()\n',
        'javascript': "'use strict';\nconst input = require('node:fs').readFileSync(0, 'utf8');\n// Implement Dijkstra with int64/BigInt distances.\n",
        'cpp': '#include <bits/stdc++.h>\nusing namespace std;\nint main(){ios::sync_with_stdio(false);cin.tie(nullptr); /* Implement here. */}\n',
        'java': 'import java.util.*;\npublic class Main { public static void main(String[] args){ Scanner in=new Scanner(System.in); /* Implement here. */ } }\n',
    }
    stdio_mutants = {
        'python': 'print(-1)\n',
        'javascript': 'console.log(-1);\n',
        'cpp': '#include <iostream>\nint main(){std::cout<<-1<<"\\n";}\n',
        'java': 'public class Main {public static void main(String[] x){System.out.println(-1);}}\n',
    }
    # Use custom stdio helper via save() behavior: call stdio() directly
    stdio(
        '27-dijkstra-latency',
        'Độ trễ đường truyền ngắn nhất (Dijkstra 64-bit)',
        'Cho đồ thị có hướng n đỉnh (0..n−1) và m cạnh (u, v, w) với trọng số không âm w (có thể tới 10¹²). '
        'Tìm tổng trọng số nhỏ nhất từ s tới t; in −1 nếu không tới được.\n\n'
        '**Input:** n m s t; tiếp theo m dòng u v w.\n**Output:** một số nguyên 64 bit.\n\n'
        '**Giới hạn:** 1 ≤ n ≤ 50000; 0 ≤ m ≤ 100000; 0 ≤ w ≤ 10¹². Cho phép cạnh song song và khuyên.',
        'Dijkstra với min-heap và kiểu 64-bit (BigInt trong JavaScript, long long trong C++, long trong Java). '
        'Bỏ qua bản ghi heap cũ khi d > dist[u]. Độ phức tạp O((n+m) log n). Mutant dùng BFS hoặc int32 sẽ sai.',
        ['graph', 'dijkstra', 'heap', 'int64', 'hard'],
        [
            ('4 5 0 3\n0 1 4\n0 2 1\n2 1 2\n1 3 1\n2 3 8\n', '4\n'),
            ('3 1 0 2\n0 1 10\n', '-1\n'),
            ('1 0 0 0\n', '0\n'),
            ('3 3 0 2\n0 1 1000000000000\n1 2 1000000000000\n0 2 9007199254740993\n', '2000000000000\n'),
            ('4 4 0 3\n0 1 0\n1 2 0\n2 3 0\n0 3 5\n', '0\n'),
            ('3 4 0 2\n0 1 5\n0 1 2\n1 2 3\n0 2 10\n', '5\n'),
        ],
        {
            'python': (
                'import sys, heapq\n'
                'data = list(map(int, sys.stdin.buffer.read().split()))\n'
                'n, m, s, t = data[:4]\n'
                'g = [[] for _ in range(n)]\n'
                'for i in range(m):\n'
                '    u, v, w = data[4 + 3*i : 7 + 3*i]\n'
                '    g[u].append((v, w))\n'
                'INF = 10**30\n'
                'dist = [INF] * n\n'
                'dist[s] = 0\n'
                'pq = [(0, s)]\n'
                'while pq:\n'
                '    d, u = heapq.heappop(pq)\n'
                '    if d != dist[u]:\n'
                '        continue\n'
                '    if u == t:\n'
                '        break\n'
                '    for v, w in g[u]:\n'
                '        nd = d + w\n'
                '        if nd < dist[v]:\n'
                '            dist[v] = nd\n'
                '            heapq.heappush(pq, (nd, v))\n'
                'print(-1 if dist[t] == INF else dist[t])\n'
            ),
            'javascript': (
                "const a = require('fs').readFileSync(0, 'utf8').trim().split(/\\s+/);\n"
                'const n = Number(a[0]), m = Number(a[1]), s = Number(a[2]), t = Number(a[3]);\n'
                'const g = Array.from({ length: n }, () => []);\n'
                'for (let i = 0; i < m; i++) {\n'
                '  g[Number(a[4 + 3*i])].push([Number(a[5 + 3*i]), BigInt(a[6 + 3*i])]);\n'
                '}\n'
                'const dist = Array(n).fill(null);\n'
                'dist[s] = 0n;\n'
                'const pq = [[0n, s]];\n'
                'const push = (item) => {\n'
                '  pq.push(item);\n'
                '  let i = pq.length - 1;\n'
                '  while (i > 0) {\n'
                '    const p = (i - 1) >> 1;\n'
                '    if (pq[p][0] <= pq[i][0]) break;\n'
                '    [pq[p], pq[i]] = [pq[i], pq[p]]; i = p;\n'
                '  }\n'
                '};\n'
                'const pop = () => {\n'
                '  const top = pq[0], last = pq.pop();\n'
                '  if (pq.length) {\n'
                '    pq[0] = last; let i = 0;\n'
                '    for (;;) {\n'
                '      let sm = i, l = 2*i+1, r = 2*i+2;\n'
                '      if (l < pq.length && pq[l][0] < pq[sm][0]) sm = l;\n'
                '      if (r < pq.length && pq[r][0] < pq[sm][0]) sm = r;\n'
                '      if (sm === i) break;\n'
                '      [pq[i], pq[sm]] = [pq[sm], pq[i]]; i = sm;\n'
                '    }\n'
                '  }\n'
                '  return top;\n'
                '};\n'
                'while (pq.length) {\n'
                '  const [d, u] = pop();\n'
                '  if (dist[u] !== d) continue;\n'
                '  if (u === t) break;\n'
                '  for (const [v, w] of g[u]) {\n'
                '    const nd = d + w;\n'
                '    if (dist[v] === null || nd < dist[v]) { dist[v] = nd; push([nd, v]); }\n'
                '  }\n'
                '}\n'
                'console.log(dist[t] === null ? "-1" : dist[t].toString());\n'
            ),
            'cpp': (
                '#include <bits/stdc++.h>\n'
                'using namespace std;\n'
                'int main(){\n'
                '  ios::sync_with_stdio(false);cin.tie(nullptr);\n'
                '  int n,m,s,t;if(!(cin>>n>>m>>s>>t))return 0;\n'
                '  vector<vector<pair<int,long long>>>g(n);\n'
                '  for(int i=0;i<m;i++){int u,v;long long w;cin>>u>>v>>w;g[u].push_back({v,w});}\n'
                '  const long long INF=(1LL<<62);\n'
                '  vector<long long>d(n,INF);d[s]=0;\n'
                '  priority_queue<pair<long long,int>,vector<pair<long long,int>>,greater<>>pq;\n'
                '  pq.push({0,s});\n'
                '  while(!pq.empty()){\n'
                '    auto [du,u]=pq.top();pq.pop();\n'
                '    if(du!=d[u])continue;\n'
                '    if(u==t)break;\n'
                '    for(auto [v,w]:g[u])if(du+w<d[v]){d[v]=du+w;pq.push({d[v],v});}\n'
                '  }\n'
                '  cout<<(d[t]>=INF?-1:d[t])<<"\\n";\n'
                '}\n'
            ),
            'java': (
                'import java.util.*;\n'
                'public class Main{\n'
                '  public static void main(String[]args){\n'
                '    Scanner in=new Scanner(System.in);\n'
                '    int n=in.nextInt(),m=in.nextInt(),s=in.nextInt(),t=in.nextInt();\n'
                '    List<List<long[]>>g=new ArrayList<>();\n'
                '    for(int i=0;i<n;i++)g.add(new ArrayList<>());\n'
                '    for(int i=0;i<m;i++){int u=in.nextInt(),v=in.nextInt();long w=in.nextLong();g.get(u).add(new long[]{v,w});}\n'
                '    long INF=Long.MAX_VALUE/4;long[]d=new long[n];Arrays.fill(d,INF);d[s]=0;\n'
                '    PriorityQueue<long[]>pq=new PriorityQueue<>(Comparator.comparingLong(x->x[0]));\n'
                '    pq.add(new long[]{0,s});\n'
                '    while(!pq.isEmpty()){\n'
                '      long[]cur=pq.remove();long du=cur[0];int u=(int)cur[1];\n'
                '      if(du!=d[u])continue;if(u==t)break;\n'
                '      for(long[]e:g.get(u)){int v=(int)e[0];long nd=du+e[1];if(nd<d[v]){d[v]=nd;pq.add(new long[]{nd,v});}}\n'
                '    }\n'
                '    System.out.println(d[t]>=INF?-1:d[t]);\n'
                '  }\n'
                '}\n'
            ),
        },
        difficulty='hard',
    )

    # 28. Meeting Rooms Peak Concurrency (Medium — sweep line half-open [start, end))
    function(
        '28-meeting-rooms-peak',
        'Số phòng họp tối thiểu (Sweep Line)',
        'minRooms',
        [P('intervals', A(A('int32')))],
        'int32',
        'Cho danh sách cuộc họp nửa mở [start, end) với start < end. '
        'Nếu một cuộc họp kết thúc tại thời điểm t và cuộc họp khác bắt đầu tại đúng t thì có thể dùng chung phòng. '
        'Tìm số phòng họp tối thiểu cần thiết.\n\n'
        '**Giới hạn:** 0 ≤ n ≤ 50000; −10⁹ ≤ start < end ≤ 10⁹.',
        'Sweep-line với sự kiện (start, +1) và (end, -1). Khi trùng thời điểm, xử lý -1 trước +1 để tái sử dụng phòng ngay lập tức. '
        'Độ phức tạp O(n log n), bộ nhớ O(n).',
        ['sorting', 'sweep-line', 'intervals'],
        [
            ([[[0, 30], [5, 10], [15, 20]]], 2),
            ([[[0, 10], [10, 20], [20, 30]]], 1),
            ([[]], 0),
            ([[[5, 10]]], 1),
            ([[[1, 5], [1, 5], [1, 5]]], 3),
            ([[[-10, -2], [-5, 0], [-2, 4]]], 2),
        ],
        {
            'python': (
                'events = []\n'
                'for s, e in intervals:\n'
                '    events.append((s, 1))\n'
                '    events.append((e, -1))\n'
                'events.sort()\n'
                'cur = best = 0\n'
                'for _, d in events:\n'
                '    cur += d\n'
                '    if cur > best:\n'
                '        best = cur\n'
                'return best'
            ),
            'javascript': (
                'const events = [];\n'
                'for (const [s, e] of intervals) { events.push([s, 1], [e, -1]); }\n'
                'events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);\n'
                'let cur = 0, best = 0;\n'
                'for (const [, d] of events) { cur += d; if (cur > best) best = cur; }\n'
                'return best;'
            ),
            'cpp': (
                'vector<pair<int,int>> ev;\n'
                'ev.reserve(intervals.size() * 2);\n'
                'for (auto& iv : intervals) { ev.push_back({iv[0], 1}); ev.push_back({iv[1], -1}); }\n'
                'sort(ev.begin(), ev.end());\n'
                'int cur = 0, best = 0;\n'
                'for (auto& [t, d] : ev) { cur += d; best = max(best, cur); }\n'
                'return best;'
            ),
            'java': (
                'List<int[]> ev = new ArrayList<>(intervals.size() * 2);\n'
                'for (List<Integer> iv : intervals) { ev.add(new int[]{iv.get(0), 1}); ev.add(new int[]{iv.get(1), -1}); }\n'
                'ev.sort((a, b) -> a[0] != b[0] ? Integer.compare(a[0], b[0]) : Integer.compare(a[1], b[1]));\n'
                'int cur = 0, best = 0;\n'
                'for (int[] e : ev) { cur += e[1]; if (cur > best) best = cur; }\n'
                'return best;'
            ),
        },
        difficulty='medium',
    )

    # 29. Word Break (Medium — DP guarding exponential backtracking trap)
    function(
        '29-word-break-check',
        'Tách chuỗi theo từ điển',
        'canBreakWord',
        [P('text', 'string'), P('dictionary', A('string'))],
        'boolean',
        'Kiểm tra xem chuỗi text có thể ghép từ một hoặc nhiều từ trong dictionary (có thể lặp lại từ) hay không. '
        'Chuỗi text rỗng luôn trả true.\n\n'
        '**Giới hạn:** 0 ≤ |text| ≤ 500; 0 ≤ |dictionary| ≤ 500; mỗi từ dài 1..50.',
        'Duy trì dp[i] = true nếu tiền tố độ dài i tách được. Lưu từ điển vào hash set và chỉ kiểm tra độ dài từ có thật '
        'để tránh TLE do quay lui mũ trên chuỗi kiểu "aaaa...ab". O(n × L).',
        ['dynamic-programming', 'hash-map', 'string'],
        [
            (['codenavi', ['code', 'navi']], True),
            (['applepenapple', ['apple', 'pen']], True),
            (['catsandog', ['cats', 'dog', 'sand', 'and', 'cat']], False),
            (['', ['a']], True),
            (['abc', []], False),
            (['a' * 30 + 'b', ['a', 'aa', 'aaa', 'aaaa']], False),
        ],
        {
            'python': (
                'words = set(dictionary)\n'
                'lens = sorted({len(w) for w in words if w})\n'
                'n = len(text)\n'
                'dp = [False] * (n + 1)\n'
                'dp[0] = True\n'
                'for i in range(1, n + 1):\n'
                '    for l in lens:\n'
                '        if l > i:\n'
                '            break\n'
                '        if dp[i - l] and text[i - l:i] in words:\n'
                '            dp[i] = True\n'
                '            break\n'
                'return dp[n]'
            ),
            'javascript': (
                'const words = new Set(dictionary.filter(Boolean));\n'
                'const lens = [...new Set([...words].map(w => w.length))].sort((a, b) => a - b);\n'
                'const n = text.length;\n'
                'const dp = Array(n + 1).fill(false);\n'
                'dp[0] = true;\n'
                'for (let i = 1; i <= n; i++) {\n'
                '  for (const l of lens) {\n'
                '    if (l > i) break;\n'
                '    if (dp[i - l] && words.has(text.slice(i - l, i))) { dp[i] = true; break; }\n'
                '  }\n'
                '}\n'
                'return dp[n];'
            ),
            'cpp': (
                'unordered_set<string> words;\n'
                'vector<int> lens;\n'
                'set<int> ls;\n'
                'for (auto& w : dictionary) if (!w.empty()) { words.insert(w); ls.insert((int)w.size()); }\n'
                'lens.assign(ls.begin(), ls.end());\n'
                'int n = (int)text.size();\n'
                'vector<char> dp(n + 1, 0); dp[0] = 1;\n'
                'for (int i = 1; i <= n; i++) {\n'
                '  for (int l : lens) {\n'
                '    if (l > i) break;\n'
                '    if (dp[i - l] && words.count(text.substr(i - l, l))) { dp[i] = 1; break; }\n'
                '  }\n'
                '}\n'
                'return dp[n] != 0;'
            ),
            'java': (
                'Set<String> words = new HashSet<>();\n'
                'TreeSet<Integer> ls = new TreeSet<>();\n'
                'for (String w : dictionary) if (!w.isEmpty()) { words.add(w); ls.add(w.length()); }\n'
                'int n = text.length();\n'
                'boolean[] dp = new boolean[n + 1]; dp[0] = true;\n'
                'for (int i = 1; i <= n; i++) {\n'
                '  for (int l : ls) {\n'
                '    if (l > i) break;\n'
                '    if (dp[i - l] && words.contains(text.substring(i - l, i))) { dp[i] = true; break; }\n'
                '  }\n'
                '}\n'
                'return dp[n];'
            ),
        },
        difficulty='medium',
        cpp_headers=('unordered_set',),
    )

    # 30. Disjoint Set Union (Union-Find) — class_sequence
    seq = lambda names, args: {'operations': names, 'arguments': args}
    dsu_refs = {
        'python': (
            'class NetworkClusters:\n'
            '    def __init__(self, n):\n'
            '        self.p = list(range(n))\n'
            '        self.sz = [1] * n\n'
            '        self.count = n\n'
            '    def _find(self, x):\n'
            '        while self.p[x] != x:\n'
            '            self.p[x] = self.p[self.p[x]]\n'
            '            x = self.p[x]\n'
            '        return x\n'
            '    def connect(self, a, b):\n'
            '        ra, rb = self._find(a), self._find(b)\n'
            '        if ra == rb: return False\n'
            '        if self.sz[ra] < self.sz[rb]: ra, rb = rb, ra\n'
            '        self.p[rb] = ra; self.sz[ra] += self.sz[rb]; self.count -= 1\n'
            '        return True\n'
            '    def connected(self, a, b):\n'
            '        return self._find(a) == self._find(b)\n'
            '    def components(self):\n'
            '        return self.count\n'
        ),
        'javascript': (
            'class NetworkClusters {\n'
            '  constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); this.sz = Array(n).fill(1); this.count = n; }\n'
            '  _find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }\n'
            '  connect(a, b) {\n'
            '    let ra = this._find(a), rb = this._find(b);\n'
            '    if (ra === rb) return false;\n'
            '    if (this.sz[ra] < this.sz[rb]) [ra, rb] = [rb, ra];\n'
            '    this.p[rb] = ra; this.sz[ra] += this.sz[rb]; this.count--;\n'
            '    return true;\n'
            '  }\n'
            '  connected(a, b) { return this._find(a) === this._find(b); }\n'
            '  components() { return this.count; }\n'
            '}\nmodule.exports = { NetworkClusters };\n'
        ),
        'cpp': (
            '#include <numeric>\n'
            'using namespace std;\n'
            'class NetworkClusters {\n'
            '  vector<int> p, sz; int cnt;\n'
            '  int find(int x){ while(p[x]!=x){ p[x]=p[p[x]]; x=p[x]; } return x; }\n'
            'public:\n'
            '  NetworkClusters(int n): p(n), sz(n,1), cnt(n){ iota(p.begin(), p.end(), 0); }\n'
            '  bool connect(int a,int b){ int ra=find(a),rb=find(b); if(ra==rb)return false; if(sz[ra]<sz[rb])swap(ra,rb); p[rb]=ra; sz[ra]+=sz[rb]; cnt--; return true; }\n'
            '  bool connected(int a,int b){ return find(a)==find(b); }\n'
            '  int components(){ return cnt; }\n'
            '};\n'
        ),
        'java': (
            'import java.util.*;\n'
            'class NetworkClusters {\n'
            '  private final int[] p, sz; private int cnt;\n'
            '  public NetworkClusters(int n){ p=new int[n]; sz=new int[n]; cnt=n; for(int i=0;i<n;i++){p[i]=i;sz[i]=1;} }\n'
            '  private int find(int x){ while(p[x]!=x){ p[x]=p[p[x]]; x=p[x]; } return x; }\n'
            '  public boolean connect(int a,int b){ int ra=find(a),rb=find(b); if(ra==rb)return false; if(sz[ra]<sz[rb]){int t=ra;ra=rb;rb=t;} p[rb]=ra; sz[ra]+=sz[rb]; cnt--; return true; }\n'
            '  public boolean connected(int a,int b){ return find(a)==find(b); }\n'
            '  public int components(){ return cnt; }\n'
            '}\n'
        ),
    }
    dsu_mutants = {
        'python': dsu_refs['python'].replace('if ra == rb: return False', 'if ra == rb: self.count -= 1; return False'),
        'javascript': dsu_refs['javascript'].replace('if (ra === rb) return false;', 'if (ra === rb) { this.count--; return false; }'),
        'cpp': dsu_refs['cpp'].replace('if(ra==rb)return false;', 'if(ra==rb){cnt--;return false;}'),
        'java': dsu_refs['java'].replace('if(ra==rb)return false;', 'if(ra==rb){cnt--;return false;}'),
    }
    class_problem(
        '30-network-dsu',
        'Cụm mạng phân tán (Union-Find / DSU)',
        'NetworkClusters',
        [P('n', 'int32')],
        [
            ('connect', [P('a', 'int32'), P('b', 'int32')], 'boolean'),
            ('connected', [P('a', 'int32'), P('b', 'int32')], 'boolean'),
            ('components', [], 'int32'),
        ],
        'Quản lý n máy chủ (0..n−1). connect(a, b) nối hai máy nếu chưa chung cụm và trả true (false nếu đã liên thông, không giảm số cụm). '
        'connected(a, b) kiểm tra liên thông. components() trả số thành phần liên thông hiện tại.\n\n'
        '**Giới hạn:** 0 ≤ n ≤ 100000; ≤ 100000 thao tác.',
        'Dùng Disjoint Set Union (Union-Find) với path halving/compression và union by size. Mỗi thao tác O(α(n)) khấu hao. '
        'Mutant giảm số cụm khi cạnh dư thừa bị loại ngay.',
        ['class', 'union-find', 'graph', 'dsu'],
        [
            (seq(['NetworkClusters', 'components', 'connect', 'connected', 'connect', 'components'], [[4], [], [0, 1], [0, 1], [1, 0], []]), [None, 4, True, True, False, 3]),
            (seq(['NetworkClusters', 'connect', 'connect', 'connect', 'connected', 'components'], [[5], [0, 2], [2, 4], [1, 3], [0, 4], []]), [None, True, True, True, True, 2]),
            (seq(['NetworkClusters', 'connect', 'components'], [[3], [1, 1], []]), [None, False, 3]),
            (seq(['NetworkClusters', 'components'], [[0], []]), [None, 0]),
        ],
        dsu_refs,
        dsu_mutants,
    )

    # 31. Token Bucket Rate Limiter — class_sequence (systems interview classic, exact int64)
    tb_refs = {
        'python': (
            'class TokenBucket:\n'
            '    def __init__(self, capacity, refillPerSec):\n'
            '        self.cap = capacity\n'
            '        self.rate = refillPerSec\n'
            '        self.tokens = capacity\n'
            '        self.last = 0\n'
            '        self.started = False\n'
            '    def allow(self, timestampSec, cost):\n'
            '        if not self.started:\n'
            '            self.last = timestampSec\n'
            '            self.started = True\n'
            '        if timestampSec > self.last:\n'
            '            self.tokens = min(self.cap, self.tokens + (timestampSec - self.last) * self.rate)\n'
            '            self.last = timestampSec\n'
            '        if self.tokens >= cost:\n'
            '            self.tokens -= cost\n'
            '            return True\n'
            '        return False\n'
            '    def available(self):\n'
            '        return self.tokens\n'
        ),
        'javascript': (
            'class TokenBucket {\n'
            '  constructor(capacity, refillPerSec) {\n'
            '    this.cap = BigInt(capacity); this.rate = BigInt(refillPerSec);\n'
            '    this.tokens = this.cap; this.last = 0n; this.started = false;\n'
            '  }\n'
            '  allow(timestampSec, cost) {\n'
            '    const ts = BigInt(timestampSec), c = BigInt(cost);\n'
            '    if (!this.started) { this.last = ts; this.started = true; }\n'
            '    if (ts > this.last) {\n'
            '      const next = this.tokens + (ts - this.last) * this.rate;\n'
            '      this.tokens = next < this.cap ? next : this.cap;\n'
            '      this.last = ts;\n'
            '    }\n'
            '    if (this.tokens >= c) { this.tokens -= c; return true; }\n'
            '    return false;\n'
            '  }\n'
            '  available() { return this.tokens; }\n'
            '}\nmodule.exports = { TokenBucket };\n'
        ),
        'cpp': (
            'using namespace std;\n'
            'class TokenBucket {\n'
            '  long long cap, rate, tokens, last = 0; bool started = false;\n'
            'public:\n'
            '  TokenBucket(long long capacity, long long refillPerSec): cap(capacity), rate(refillPerSec), tokens(capacity) {}\n'
            '  bool allow(long long timestampSec, long long cost){\n'
            '    if(!started){ last=timestampSec; started=true; }\n'
            '    if(timestampSec>last){ long long dt=timestampSec-last; __int128 next=(__int128)tokens+(__int128)dt*rate; tokens=next>cap?cap:(long long)next; last=timestampSec; }\n'
            '    if(tokens>=cost){ tokens-=cost; return true; }\n'
            '    return false;\n'
            '  }\n'
            '  long long available(){ return tokens; }\n'
            '};\n'
        ),
        'java': (
            'import java.util.*;\n'
            'class TokenBucket {\n'
            '  private final long cap, rate; private long tokens, last = 0; private boolean started = false;\n'
            '  public TokenBucket(long capacity, long refillPerSec){ cap=capacity; rate=refillPerSec; tokens=capacity; }\n'
            '  public boolean allow(long timestampSec, long cost){\n'
            '    if(!started){ last=timestampSec; started=true; }\n'
            '    if(timestampSec>last){\n'
            '      long dt=timestampSec-last;\n'
            '      long room=cap-tokens;\n'
            '      long add=(rate>0 && dt>room/rate)?room:dt*rate;\n'
            '      tokens+=add; last=timestampSec;\n'
            '    }\n'
            '    if(tokens>=cost){ tokens-=cost; return true; }\n'
            '    return false;\n'
            '  }\n'
            '  public long available(){ return tokens; }\n'
            '}\n'
        ),
    }
    tb_mutants = {
        'python': tb_refs['python'].replace('min(self.cap, self.tokens + (timestampSec - self.last) * self.rate)', 'self.tokens + (timestampSec - self.last) * self.rate'),
        'javascript': tb_refs['javascript'].replace('this.tokens = next < this.cap ? next : this.cap;', 'this.tokens = next;'),
        'cpp': tb_refs['cpp'].replace('tokens=next>cap?cap:(long long)next;', 'tokens=(long long)next;'),
        'java': tb_refs['java'].replace('long add=(rate>0 && dt>room/rate)?room:dt*rate;', 'long add=dt*rate;'),
    }
    class_problem(
        '31-token-bucket-limiter',
        'Bộ giới hạn tốc độ Token Bucket',
        'TokenBucket',
        [P('capacity', 'int64'), P('refillPerSec', 'int64')],
        [
            ('allow', [P('timestampSec', 'int64'), P('cost', 'int64')], 'boolean'),
            ('available', [], 'int64'),
        ],
        'Xây dựng bộ rate limiter Token Bucket khởi đầu đầy capacity token. '
        'Mỗi lần gọi allow(timestampSec, cost) (timestampSec không giảm), nạp thêm (timestampSec − last) × refillPerSec token '
        '(không vượt capacity). Nếu còn đủ ≥ cost thì trừ token và trả true, ngược lại giữ nguyên số token và trả false. '
        'available() trả số token hiện tại.\n\n'
        '**Giới hạn:** 0 ≤ capacity, refillPerSec, cost ≤ 10¹²; timestampSec không giảm.',
        'Lần gọi đầu tiên neo last = timestampSec. Khi thời gian tiến lên, cần kẹp trần capacity và phòng tràn số khi nhân dt × rate '
        '(dùng BigInt trong JS, __int128 trong C++, chia kiểm trần trong Java). O(1) mỗi thao tác.',
        ['class', 'rate-limiter', 'systems', 'int64'],
        [
            (seq(['TokenBucket', 'allow', 'allow', 'available', 'allow', 'available'], [[I64(10), I64(2)], [I64(100), I64(6)], [I64(100), I64(6)], [], [I64(101), I64(6)], []]), [None, True, False, I64(4), True, I64(0)]),
            (seq(['TokenBucket', 'allow', 'available', 'allow', 'available'], [[I64(5), I64(10)], [I64(0), I64(4)], [], [I64(1000000), I64(5)], []]), [None, True, I64(1), True, I64(0)]),
            (seq(['TokenBucket', 'allow', 'available'], [[I64(0), I64(5)], [I64(10), I64(1)], []]), [None, False, I64(0)]),
            (seq(['TokenBucket', 'allow', 'allow', 'available'], [[I64(1000000000000), I64(1)], [I64(1), I64(999999999999)], [I64(3), I64(3)], []]), [None, True, True, I64(0)]),
        ],
        tb_refs,
        tb_mutants,
    )

    # 32. Binary Tree Maximum Path Sum (Hard — handles all-negative trees!)
    function(
        '32-tree-max-path',
        'Tổng đường đi lớn nhất trong cây nhị phân',
        'maxPathSum',
        [P('root', T('int32'))],
        'int64',
        'Một đường đi hợp lệ nối hai node bất kỳ trên cây nhị phân (có thể chỉ gồm 1 node), đi theo cạnh cha-con, mỗi node đi qua tối đa 1 lần. '
        'Tìm tổng giá trị lớn nhất trên một đường đi. Đảm bảo cây có ít nhất 1 node.\n\n'
        '**Giới hạn:** 1 ≤ số node ≤ 50000; −10⁹ ≤ node.val ≤ 10⁹.',
        'Duyệt post-order lặp (hoặc đệ quy) trả về đóng góp đơn nhánh lớn nhất max(0, gain) từ mỗi con. '
        'Cập nhật đáp án toàn cục bằng node.val + left + right. Dùng int64 để tránh tràn khi cộng nhiều node lớn và khởi tạo best bằng -∞ '
        '(không dùng 0 để xử lý đúng cây toàn số âm!).',
        ['tree', 'dfs', 'dynamic-programming', 'int64', 'hard'],
        [
            ([[1, 2, 3]], I64(6)),
            ([[-10, 9, 20, None, None, 15, 7]], I64(42)),
            ([[-3]], I64(-3)),
            ([[-5, -2, -1]], I64(-1)),
            ([[2, -1]], I64(2)),
            ([[1000000000, 1000000000, 1000000000]], I64(3000000000)),
        ],
        {
            'python': (
                'best = None\n'
                'gain = {}\n'
                'stack = [(root, False)]\n'
                'while stack:\n'
                '    node, done = stack.pop()\n'
                '    if node is None:\n'
                '        continue\n'
                '    if done:\n'
                '        lg = max(0, gain.get(id(node.left), 0)) if node.left is not None else 0\n'
                '        rg = max(0, gain.get(id(node.right), 0)) if node.right is not None else 0\n'
                '        cand = node.val + lg + rg\n'
                '        if best is None or cand > best:\n'
                '            best = cand\n'
                '        gain[id(node)] = node.val + max(lg, rg)\n'
                '    else:\n'
                '        stack.append((node, True))\n'
                '        if node.left is not None: stack.append((node.left, False))\n'
                '        if node.right is not None: stack.append((node.right, False))\n'
                'return best if best is not None else 0'
            ),
            'javascript': (
                'let best = null;\n'
                'const gain = new Map();\n'
                'const stack = [[root, false]];\n'
                'while (stack.length) {\n'
                '  const [node, done] = stack.pop();\n'
                '  if (!node) continue;\n'
                '  if (done) {\n'
                '    const lRaw = node.left ? (gain.get(node.left) ?? 0n) : 0n;\n'
                '    const rRaw = node.right ? (gain.get(node.right) ?? 0n) : 0n;\n'
                '    const lg = lRaw > 0n ? lRaw : 0n;\n'
                '    const rg = rRaw > 0n ? rRaw : 0n;\n'
                '    const v = BigInt(node.val);\n'
                '    const cand = v + lg + rg;\n'
                '    if (best === null || cand > best) best = cand;\n'
                '    gain.set(node, v + (lg > rg ? lg : rg));\n'
                '  } else {\n'
                '    stack.push([node, true]);\n'
                '    if (node.left) stack.push([node.left, false]);\n'
                '    if (node.right) stack.push([node.right, false]);\n'
                '  }\n'
                '}\n'
                'return best === null ? 0n : best;'
            ),
            'cpp': (
                'long long best = LLONG_MIN;\n'
                'unordered_map<TreeNode<int>*, long long> gain;\n'
                'vector<pair<TreeNode<int>*, bool>> st;\n'
                'if (root) st.push_back({root, false});\n'
                'while (!st.empty()) {\n'
                '  auto [node, done] = st.back(); st.pop_back();\n'
                '  if (done) {\n'
                '    long long lg = node->left ? max(0LL, gain[node->left]) : 0LL;\n'
                '    long long rg = node->right ? max(0LL, gain[node->right]) : 0LL;\n'
                '    best = max(best, (long long)node->val + lg + rg);\n'
                '    gain[node] = (long long)node->val + max(lg, rg);\n'
                '  } else {\n'
                '    st.push_back({node, true});\n'
                '    if (node->left) st.push_back({node->left, false});\n'
                '    if (node->right) st.push_back({node->right, false});\n'
                '  }\n'
                '}\n'
                'return best == LLONG_MIN ? 0LL : best;'
            ),
            'java': (
                'long best = Long.MIN_VALUE;\n'
                'IdentityHashMap<TreeNode<Integer>, Long> gain = new IdentityHashMap<>();\n'
                'ArrayDeque<TreeNode<Integer>> s1 = new ArrayDeque<>();\n'
                'ArrayDeque<TreeNode<Integer>> order = new ArrayDeque<>();\n'
                'if (root != null) s1.push(root);\n'
                'while (!s1.isEmpty()) {\n'
                '  TreeNode<Integer> u = s1.pop(); order.push(u);\n'
                '  if (u.left != null) s1.push(u.left);\n'
                '  if (u.right != null) s1.push(u.right);\n'
                '}\n'
                'while (!order.isEmpty()) {\n'
                '  TreeNode<Integer> u = order.pop();\n'
                '  long lg = u.left != null ? Math.max(0L, gain.getOrDefault(u.left, 0L)) : 0L;\n'
                '  long rg = u.right != null ? Math.max(0L, gain.getOrDefault(u.right, 0L)) : 0L;\n'
                '  long v = u.val;\n'
                '  best = Math.max(best, v + lg + rg);\n'
                '  gain.put(u, v + Math.max(lg, rg));\n'
                '}\n'
                'return best == Long.MIN_VALUE ? 0L : best;'
            ),
        },
        difficulty='hard',
        cpp_headers=('climits', 'unordered_map'),
    )
