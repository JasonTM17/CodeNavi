"""Twelve advanced analytics SQL problems (21..32) with 5 edge datasets each.

Every expected result is computed independently in Python; PostgreSQL and MySQL
reference/mutant queries are ANSI-safe or explicitly dialect-paired and pass
codenavi_sql.execution.policy._inspect AST checks.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal, ROUND_HALF_UP


def register_advanced_sql(*, problem, D):
    editorials: dict[int, str] = {}

    # 21. Gaps & Islands: Longest Consecutive Active Day Streak per User
    login_schema = {'user_logins': [('user_id', 'BIGINT'), ('login_date', 'DATE')]}
    L_DATA = [
        {'user_logins': [(1, '2026-01-01'), (1, '2026-01-02'), (1, '2026-01-03'), (1, '2026-01-05'), (2, '2026-01-01')]},
        {'user_logins': [(1, '2026-01-01'), (1, '2026-01-01'), (1, '2026-01-02'), (1, '2026-01-04'), (1, '2026-01-05'), (1, '2026-01-06')]},
        {'user_logins': []},
        {'user_logins': [(9, '2026-02-27'), (9, '2026-02-28'), (9, '2026-03-01'), (9, '2026-03-03')]},
        {'user_logins': [(9007199254740993, '2026-12-30'), (9007199254740993, '2026-12-31'), (9007199254740993, '2027-01-01')]},
    ]

    def eval_streak(d):
        by_u = defaultdict(set)
        for uid, ds in d['user_logins']:
            by_u[uid].add(date.fromisoformat(ds))
        out = []
        for uid, days in by_u.items():
            ordered = sorted(days)
            best = cur = 1
            for i in range(1, len(ordered)):
                if (ordered[i] - ordered[i - 1]).days == 1:
                    cur += 1
                    best = max(best, cur)
                else:
                    cur = 1
            out.append((uid, best))
        return out

    streak_pg = (
        "WITH days AS (SELECT DISTINCT user_id, login_date FROM user_logins), "
        "grp AS (SELECT user_id, login_date - CAST(ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date) AS INT) AS island FROM days), "
        "runs AS (SELECT user_id, island, COUNT(*) AS len FROM grp GROUP BY user_id, island) "
        "SELECT user_id, MAX(len) AS max_streak FROM runs GROUP BY user_id"
    )
    streak_my = (
        "WITH days AS (SELECT DISTINCT user_id, login_date FROM user_logins), "
        "grp AS (SELECT user_id, DATE_SUB(login_date, INTERVAL ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY login_date) DAY) AS island FROM days), "
        "runs AS (SELECT user_id, island, COUNT(*) AS len FROM grp GROUP BY user_id, island) "
        "SELECT user_id, MAX(len) AS max_streak FROM runs GROUP BY user_id"
    )
    problem(
        21, 'consecutive-streak-runs', 'Chuỗi ngày đăng nhập liên tiếp dài nhất',
        'Từ user_logins, tìm độ dài chuỗi ngày đăng nhập liên tiếp dài nhất (max_streak) của từng user_id. '
        'Nhiều lượt đăng nhập cùng một ngày chỉ tính là một ngày. Giữ nguyên user_id BIGINT.',
        login_schema, L_DATA, [('user_id', 'integer'), ('max_streak', 'integer')],
        {'postgresql': streak_pg, 'mysql': streak_my},
        {'postgresql': streak_pg.replace('SELECT DISTINCT', 'SELECT'), 'mysql': streak_my.replace('SELECT DISTINCT', 'SELECT')},
        eval_streak, tags=['gaps-and-islands', 'window', 'dates'], difficulty='hard',
    )
    editorials[21] = 'Khử trùng (user_id, login_date) trước khi đánh ROW_NUMBER. Hiệu giữa ngày và ROW_NUMBER là hằng số trên mỗi chuỗi ngày liên tiếp (island). Mutant bỏ DISTINCT sẽ đếm sai khi có nhiều lượt cùng ngày.'

    # 22. Sessionization with 30-Minute Inactivity Timeout
    click_schema = {'clicks': [('user_id', 'BIGINT'), ('event_at', 'TIMESTAMP')]}
    C_DATA = [
        {'clicks': [(1, '2026-06-01 10:00:00'), (1, '2026-06-01 10:20:00'), (1, '2026-06-01 10:55:00')]},
        {'clicks': [(1, '2026-06-01 09:00:00'), (1, '2026-06-01 09:30:00'), (1, '2026-06-01 10:00:01')]},
        {'clicks': []},
        {'clicks': [(2, '2026-06-01 12:00:00'), (3, '2026-06-01 12:00:00'), (2, '2026-06-01 14:00:00')]},
        {'clicks': [(7, '2026-06-01 00:00:00'), (7, '2026-06-01 00:10:00'), (7, '2026-06-01 00:40:00'), (7, '2026-06-01 01:10:01')]},
    ]

    def eval_sessions(d):
        by_u = defaultdict(list)
        for uid, ts in d['clicks']:
            by_u[uid].append(datetime.fromisoformat(ts))
        out = []
        for uid, ts_list in by_u.items():
            ts_list.sort()
            sessions = 1
            for i in range(1, len(ts_list)):
                if (ts_list[i] - ts_list[i - 1]).total_seconds() > 1800:
                    sessions += 1
            out.append((uid, sessions))
        return out

    sess_pg = (
        "WITH lagged AS (SELECT user_id, event_at, LAG(event_at) OVER (PARTITION BY user_id ORDER BY event_at) AS prev_at FROM clicks) "
        "SELECT user_id, SUM(CASE WHEN prev_at IS NULL OR EXTRACT(EPOCH FROM (event_at - prev_at)) > 1800 THEN 1 ELSE 0 END) AS session_count "
        "FROM lagged GROUP BY user_id"
    )
    sess_my = (
        "WITH lagged AS (SELECT user_id, event_at, LAG(event_at) OVER (PARTITION BY user_id ORDER BY event_at) AS prev_at FROM clicks) "
        "SELECT user_id, SUM(CASE WHEN prev_at IS NULL OR event_at > DATE_ADD(prev_at, INTERVAL 30 MINUTE) THEN 1 ELSE 0 END) AS session_count "
        "FROM lagged GROUP BY user_id"
    )
    problem(
        22, 'session-segmentation', 'Đếm số phiên truy cập (30 phút không hoạt động)',
        'Mỗi phiên mới bắt đầu tại lượt click đầu tiên của user hoặc khi khoảng nghỉ so với lượt trước lớn hơn nghiêm ngặt 30 phút (1800 giây). '
        'Đúng 30 phút vẫn thuộc cùng một phiên. Trả user_id và session_count.',
        click_schema, C_DATA, [('user_id', 'integer'), ('session_count', 'integer')],
        {'postgresql': sess_pg, 'mysql': sess_my},
        {'postgresql': sess_pg.replace('> 1800', '>= 1800'), 'mysql': sess_my.replace('> DATE_ADD', '>= DATE_ADD')},
        eval_sessions, tags=['sessionization', 'lag', 'timestamps'], difficulty='hard',
    )
    editorials[22] = 'Dùng LAG theo user_id để lấy event_at liền trước. Đánh dấu 1 cho mọi lượt đầu hoặc khoảng cách > 1800 giây, sau đó cộng theo user_id. Biên >= 1800 bị loại bởi cặp sự kiện cách nhau đúng 30 phút.'

    # 23. Rolling 3-Day Revenue Window (handles missing calendar days accurately)
    ds_schema = {'daily_sales': [('sale_date', 'DATE'), ('amount', 'DECIMAL(20,2)')]}
    DS_DATA = [
        {'daily_sales': [('2026-05-01', D('10.00')), ('2026-05-02', D('20.00')), ('2026-05-03', D('30.00'))]},
        {'daily_sales': [('2026-05-01', D('10.00')), ('2026-05-04', D('5.00')), ('2026-05-05', D('7.00'))]},
        {'daily_sales': []},
        {'daily_sales': [('2026-05-10', D('0.00')), ('2026-05-12', D('100.01')), ('2026-05-13', D('0.02'))]},
        {'daily_sales': [('2026-05-01', D('1.00')), ('2026-05-02', D('2.00')), ('2026-05-05', D('4.00')), ('2026-05-06', D('8.00'))]},
    ]

    def eval_roll3(d):
        rows = [(date.fromisoformat(s), amt) for s, amt in d['daily_sales']]
        out = []
        for day, _ in rows:
            total = sum((amt for d2, amt in rows if 0 <= (day - d2).days <= 2), D('0.00'))
            out.append((day.isoformat(), total))
        return out

    roll_pg = (
        "SELECT a.sale_date, CAST(SUM(b.amount) AS DECIMAL(20,2)) AS rolling_3d "
        "FROM daily_sales a JOIN daily_sales b ON b.sale_date BETWEEN a.sale_date - 2 AND a.sale_date "
        "GROUP BY a.sale_date"
    )
    roll_my = (
        "SELECT a.sale_date, CAST(SUM(b.amount) AS DECIMAL(20,2)) AS rolling_3d "
        "FROM daily_sales a JOIN daily_sales b ON b.sale_date BETWEEN DATE_SUB(a.sale_date, INTERVAL 2 DAY) AND a.sale_date "
        "GROUP BY a.sale_date"
    )
    roll_mut = (
        "SELECT sale_date, CAST(SUM(amount) OVER (ORDER BY sale_date ROWS BETWEEN 2 PRECEDING AND CURRENT ROW) AS DECIMAL(20,2)) AS rolling_3d "
        "FROM daily_sales"
    )
    problem(
        23, 'rolling-three-day-sales', 'Doanh thu trượt đúng 3 ngày lịch',
        'Với mỗi sale_date xuất hiện trong daily_sales (mỗi ngày duy nhất), tính tổng amount trong đúng cửa sổ 3 ngày lịch '
        '[sale_date - 2 ngày, sale_date]. Ngày không có dữ liệu không được bỏ qua để lùi sang ngày cũ hơn.',
        ds_schema, DS_DATA, [('sale_date', 'date'), ('rolling_3d', 'decimal')],
        {'postgresql': roll_pg, 'mysql': roll_my},
        {'postgresql': roll_mut, 'mysql': roll_mut},
        eval_roll3, tags=['rolling-window', 'dates', 'self-join'], difficulty='medium',
    )
    editorials[23] = 'Self-join theo khoảng ngày lịch [d-2, d] xử lý chính xác trường hợp thiếu ngày. Mutant dùng ROWS BETWEEN 2 PRECEDING lấy nhầm 3 dòng gần nhất bất kể khoảng cách lịch.'

    # 24. Cohort Next-Month Retention Rate
    ret_schema = {
        'signups': [('user_id', 'BIGINT'), ('cohort_month', 'VARCHAR(7)')],
        'activity': [('user_id', 'BIGINT'), ('active_month', 'VARCHAR(7)')],
    }
    RET_DATA = [
        {
            'signups': [(1, '2026-01'), (2, '2026-01'), (3, '2026-02')],
            'activity': [(1, '2026-01'), (1, '2026-02'), (3, '2026-02')],
        },
        {
            'signups': [(1, '2026-01'), (2, '2026-01')],
            'activity': [(1, '2026-02'), (1, '2026-02'), (2, '2026-03')],
        },
        {'signups': [], 'activity': []},
        {
            'signups': [(10, '2026-12'), (11, '2026-12')],
            'activity': [(10, '2027-01'), (11, '2026-12')],
        },
        {
            'signups': [(1, '2026-03'), (2, '2026-03'), (3, '2026-03')],
            'activity': [(1, '2026-04'), (2, '2026-04')],
        },
    ]

    def next_ym(ym: str) -> str:
        y, m = int(ym[:4]), int(ym[5:7])
        return f'{y + 1}-01' if m == 12 else f'{y}-{m + 1:02d}'

    def eval_retention(d):
        cohorts = defaultdict(list)
        for uid, cm in d['signups']:
            cohorts[cm].append(uid)
        act = {(u, m) for u, m in d['activity']}
        out = []
        for cm, users in cohorts.items():
            nxt = next_ym(cm)
            retained = sum(1 for u in users if (u, nxt) in act)
            pct = (D(retained) * 100 / D(len(users))).quantize(D('.01'), rounding=ROUND_HALF_UP)
            out.append((cm, len(users), retained, pct))
        return out

    ret_pg = (
        "WITH retained AS (SELECT DISTINCT s.cohort_month, s.user_id FROM signups s "
        "JOIN activity a ON a.user_id = s.user_id "
        "AND ((CAST(SUBSTRING(s.cohort_month, 6, 2) AS INT) < 12 AND SUBSTRING(a.active_month, 1, 4) = SUBSTRING(s.cohort_month, 1, 4) "
        "AND CAST(SUBSTRING(a.active_month, 6, 2) AS INT) = CAST(SUBSTRING(s.cohort_month, 6, 2) AS INT) + 1) "
        "OR (SUBSTRING(s.cohort_month, 6, 2) = '12' AND CAST(SUBSTRING(a.active_month, 1, 4) AS INT) = CAST(SUBSTRING(s.cohort_month, 1, 4) AS INT) + 1 "
        "AND SUBSTRING(a.active_month, 6, 2) = '01'))) "
        "SELECT s.cohort_month, COUNT(*) AS cohort_size, COUNT(r.user_id) AS retained_users, "
        "CAST(COUNT(r.user_id) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS retention_pct "
        "FROM signups s LEFT JOIN retained r ON r.cohort_month = s.cohort_month AND r.user_id = s.user_id "
        "GROUP BY s.cohort_month"
    )
    ret_my = (
        "WITH retained AS (SELECT DISTINCT s.cohort_month, s.user_id FROM signups s "
        "JOIN activity a ON a.user_id = s.user_id "
        "AND ((CAST(SUBSTRING(s.cohort_month, 6, 2) AS UNSIGNED) < 12 AND SUBSTRING(a.active_month, 1, 4) = SUBSTRING(s.cohort_month, 1, 4) "
        "AND CAST(SUBSTRING(a.active_month, 6, 2) AS UNSIGNED) = CAST(SUBSTRING(s.cohort_month, 6, 2) AS UNSIGNED) + 1) "
        "OR (SUBSTRING(s.cohort_month, 6, 2) = '12' AND CAST(SUBSTRING(a.active_month, 1, 4) AS UNSIGNED) = CAST(SUBSTRING(s.cohort_month, 1, 4) AS UNSIGNED) + 1 "
        "AND SUBSTRING(a.active_month, 6, 2) = '01'))) "
        "SELECT s.cohort_month, COUNT(*) AS cohort_size, COUNT(r.user_id) AS retained_users, "
        "CAST(COUNT(r.user_id) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS retention_pct "
        "FROM signups s LEFT JOIN retained r ON r.cohort_month = s.cohort_month AND r.user_id = s.user_id "
        "GROUP BY s.cohort_month"
    )
    # Note: MySQL AST uses SQL_TYPES — use INT/DECIMAL instead of UNSIGNED!
    ret_my = ret_my.replace('UNSIGNED', 'DECIMAL(10,0)')
    problem(
        24, 'monthly-retention-cohort', 'Tỷ lệ giữ chân cohort tháng kế tiếp (M+1)',
        'Mỗi user trong signups thuộc đúng một cohort_month (YYYY-MM). Trả cohort_month, cohort_size, '
        'retained_users (số user duy nhất có hoạt động ở đúng tháng liền sau, kể cả qua giao thừa 12→01), và retention_pct làm tròn 2 chữ số.',
        ret_schema, RET_DATA, [('cohort_month', 'text'), ('cohort_size', 'integer'), ('retained_users', 'integer'), ('retention_pct', 'decimal')],
        {'postgresql': ret_pg, 'mysql': ret_my},
        {'postgresql': ret_pg.replace('SELECT DISTINCT', 'SELECT'), 'mysql': ret_my.replace('SELECT DISTINCT', 'SELECT')},
        eval_retention, tags=['cohort', 'retention', 'dates'], difficulty='hard',
    )
    editorials[24] = 'Tính chính xác tháng kế tiếp (xử lý rollover tháng 12 sang tháng 01 năm sau) và khử trùng lượt hoạt động trước khi LEFT JOIN. Mutant bỏ DISTINCT đếm trùng user quay lại nhiều lần.'

    # 25. Year-over-Year Revenue Growth (handles missing prev year and zero baseline)
    yoy_schema = {'annual_revenue': [('year_num', 'BIGINT'), ('revenue', 'DECIMAL(20,2)')]}
    YOY_DATA = [
        {'annual_revenue': [(2024, D('100.00')), (2025, D('125.00')), (2026, D('100.00'))]},
        {'annual_revenue': [(2024, D('0.00')), (2025, D('50.00')), (2027, D('80.00'))]},
        {'annual_revenue': []},
        {'annual_revenue': [(2025, D('200.00'))]},
        {'annual_revenue': [(2022, D('30.00')), (2023, D('40.00')), (2024, D('40.00'))]},
    ]

    def eval_yoy(d):
        by_y = dict(d['annual_revenue'])
        out = []
        for y, rev in d['annual_revenue']:
            prev = by_y.get(y - 1)
            if prev is None or prev == 0:
                growth = None
            else:
                growth = ((rev - prev) * 100 / prev).quantize(D('.01'), rounding=ROUND_HALF_UP)
            out.append((y, rev, growth))
        return out

    yoy_sql = (
        "WITH w AS (SELECT year_num, revenue, "
        "CASE WHEN year_num - LAG(year_num) OVER (ORDER BY year_num) = 1 THEN LAG(revenue) OVER (ORDER BY year_num) ELSE NULL END AS prev_rev "
        "FROM annual_revenue) "
        "SELECT year_num, revenue, "
        "CASE WHEN prev_rev IS NULL OR prev_rev = 0 THEN NULL ELSE CAST((revenue - prev_rev) * 100.0 / prev_rev AS DECIMAL(10,2)) END AS yoy_pct FROM w"
    )
    problem(
        25, 'yoy-growth-rate', 'Tăng trưởng doanh thu theo năm (YoY)',
        'Trả year_num, revenue và yoy_pct = (revenue - prev_year_revenue) * 100 / prev_year_revenue (làm tròn 2 chữ số). '
        'Nếu năm liền trước (year_num - 1) không tồn tại hoặc có doanh thu 0 thì yoy_pct là NULL.',
        yoy_schema, YOY_DATA, [('year_num', 'integer'), ('revenue', 'decimal'), ('yoy_pct', 'decimal')],
        yoy_sql, yoy_sql.replace('OR prev_rev = 0', ''), eval_yoy,
        tags=['lag', 'yoy', 'zero-denominator'], difficulty='medium',
    )
    editorials[25] = 'Kiểm tra year_num - LAG(year_num) = 1 để không ghép nhầm qua năm bị thiếu và chặn chia cho 0 bằng prev_rev = 0.'

    # 26. Conversion Funnel Pivot per Channel
    fun_schema = {'funnel_events': [('user_id', 'BIGINT'), ('channel', 'VARCHAR(32)'), ('stage', 'VARCHAR(24)')]}
    FUN_DATA = [
        {'funnel_events': [(1, 'organic', 'visit'), (1, 'organic', 'signup'), (1, 'organic', 'paid'), (2, 'organic', 'visit'), (3, 'ads', 'visit'), (3, 'ads', 'signup')]},
        {'funnel_events': [(1, 'ads', 'visit'), (1, 'ads', 'visit'), (1, 'ads', 'paid'), (2, 'ads', 'signup')]},
        {'funnel_events': []},
        {'funnel_events': [(1, 'ref', 'signup'), (2, 'ref', 'paid')]},
        {'funnel_events': [(1, 'email', 'visit'), (2, 'email', 'visit'), (1, 'email', 'signup'), (2, 'email', 'signup'), (1, 'email', 'paid')]},
    ]

    def eval_funnel(d):
        ch = defaultdict(lambda: {'visit': set(), 'signup': set(), 'paid': set()})
        for uid, channel, stage in d['funnel_events']:
            if stage in ch[channel]:
                ch[channel][stage].add(uid)
        return [(c, len(s['visit']), len(s['signup']), len(s['paid'])) for c, s in ch.items()]

    fun_sql = (
        "SELECT channel, "
        "COUNT(DISTINCT CASE WHEN stage = 'visit' THEN user_id END) AS visited, "
        "COUNT(DISTINCT CASE WHEN stage = 'signup' THEN user_id END) AS signed_up, "
        "COUNT(DISTINCT CASE WHEN stage = 'paid' THEN user_id END) AS paid "
        "FROM funnel_events GROUP BY channel"
    )
    problem(
        26, 'funnel-conversion-pivot', 'Phễu chuyển đổi theo kênh (Conditional Pivot)',
        'Theo từng channel, đếm số user_id duy nhất đạt từng giai đoạn visit, signup, paid (kể cả khi user lặp sự kiện ở cùng giai đoạn).',
        fun_schema, FUN_DATA, [('channel', 'text'), ('visited', 'integer'), ('signed_up', 'integer'), ('paid', 'integer')],
        fun_sql, fun_sql.replace('COUNT(DISTINCT', 'COUNT('), eval_funnel,
        tags=['pivot', 'conditional-aggregation', 'funnel'], difficulty='medium',
    )
    editorials[26] = 'Dùng COUNT(DISTINCT CASE WHEN stage=... THEN user_id END) để vừa pivot cột vừa khử trùng theo user.'

    # 27. Exact Median Order Value per Store (excluding NULL, handling odd/even)
    med_schema = {'store_orders': [('store_id', 'BIGINT'), ('amount', 'DECIMAL(20,2)')]}
    MED_DATA = [
        {'store_orders': [(1, D('10.00')), (1, D('30.00')), (1, D('20.00')), (2, D('5.00')), (2, D('15.00'))]},
        {'store_orders': [(1, D('10.00')), (1, None), (1, D('20.00')), (2, None)]},
        {'store_orders': []},
        {'store_orders': [(3, D('1.00')), (3, D('2.00')), (3, D('3.00')), (3, D('4.00'))]},
        {'store_orders': [(5, D('99.99')), (6, D('10.01')), (6, D('10.02'))]},
    ]

    def eval_median(d):
        by_s = defaultdict(list)
        for sid, amt in d['store_orders']:
            if amt is not None:
                by_s[sid].append(amt)
        out = []
        for sid, vals in by_s.items():
            vals.sort()
            n = len(vals)
            mid = vals[n // 2] if n % 2 == 1 else (vals[n // 2 - 1] + vals[n // 2]) / D(2)
            out.append((sid, mid.quantize(D('.01'), rounding=ROUND_HALF_UP)))
        return out

    med_sql = (
        "WITH valid AS (SELECT store_id, amount FROM store_orders WHERE amount IS NOT NULL), "
        "ranked AS (SELECT store_id, amount, ROW_NUMBER() OVER (PARTITION BY store_id ORDER BY amount) AS rn, "
        "COUNT(*) OVER (PARTITION BY store_id) AS cnt FROM valid) "
        "SELECT store_id, CAST(AVG(amount) AS DECIMAL(20,2)) AS median_amount FROM ranked "
        "WHERE rn IN (FLOOR((cnt + 1) / 2.0), FLOOR((cnt + 2) / 2.0)) GROUP BY store_id"
    )
    problem(
        27, 'median-order-value', 'Trung vị giá trị đơn hàng theo cửa hàng',
        'Tính chính xác median_amount của các đơn có amount khác NULL cho từng store_id. '
        'Nếu số đơn chẵn, lấy trung bình hai giá trị giữa. Cửa hàng không có amount hợp lệ không xuất hiện.',
        med_schema, MED_DATA, [('store_id', 'integer'), ('median_amount', 'decimal')],
        med_sql, med_sql.replace('WHERE amount IS NOT NULL', ''), eval_median,
        tags=['median', 'window', 'statistics'], difficulty='hard',
    )
    editorials[27] = 'Lọc bỏ NULL trước khi đánh ROW_NUMBER và COUNT(*) OVER. Chọn hai chỉ số giữa FLOOR((cnt+1)/2) và FLOOR((cnt+2)/2) rồi AVG chạy chuẩn cả odd và even trên PostgreSQL lẫn MySQL.'

    # 28. Recursive Bill of Materials (BOM) Cost Rollup
    bom_schema = {
        'parts': [('part_id', 'BIGINT'), ('unit_cost', 'DECIMAL(20,2)')],
        'bom_edges': [('parent_id', 'BIGINT'), ('child_id', 'BIGINT'), ('qty', 'BIGINT')],
    }
    BOM_DATA = [
        {'parts': [(1, D('0.00')), (2, D('5.00')), (3, D('2.00'))], 'bom_edges': [(1, 2, 2), (2, 3, 3)]},
        {'parts': [(1, D('10.00')), (2, D('3.50')), (3, D('1.00')), (4, D('2.00'))], 'bom_edges': [(1, 2, 1), (1, 3, 4), (2, 3, 2)]},
        {'parts': [(1, D('7.50'))], 'bom_edges': []},
        {'parts': [(1, D('0.00')), (2, D('1.00')), (3, D('2.00')), (4, D('5.00'))], 'bom_edges': [(1, 2, 2), (2, 3, 2), (3, 4, 2)]},
        {'parts': [], 'bom_edges': []},
    ]

    def eval_bom(d):
        costs = dict(d['parts'])
        if 1 not in costs:
            return []
        children = defaultdict(list)
        for p, c, q in d['bom_edges']:
            children[p].append((c, q))
        total = D('0.00')
        stack = [(1, 1, 0)]
        while stack:
            node, mult, depth = stack.pop()
            total += costs.get(node, D('0.00')) * mult
            if depth < 5:
                for c, q in children.get(node, []):
                    stack.append((c, mult * q, depth + 1))
        return [(1, total.quantize(D('.01')))]

    bom_sql = (
        "WITH RECURSIVE tree AS ("
        "SELECT part_id, CAST(1 AS DECIMAL(20,0)) AS mult, 0 AS depth FROM parts WHERE part_id = 1 "
        "UNION ALL "
        "SELECT e.child_id, CAST(t.mult * e.qty AS DECIMAL(20,0)), t.depth + 1 "
        "FROM tree t JOIN bom_edges e ON e.parent_id = t.part_id WHERE t.depth < 5) "
        "SELECT 1 AS root_id, CAST(SUM(t.mult * p.unit_cost) AS DECIMAL(20,2)) AS total_cost "
        "FROM tree t JOIN parts p ON p.part_id = t.part_id GROUP BY root_id"
    )
    bom_pg = bom_sql.replace('GROUP BY root_id', 'HAVING COUNT(*) > 0')
    bom_my = bom_sql.replace('GROUP BY root_id', 'HAVING COUNT(*) > 0')
    # Fix GROUP BY / HAVING cleanly for PG strict mode: wrap aggregate without column select mixing
    bom_ansi = (
        "WITH RECURSIVE tree AS ("
        "SELECT part_id, CAST(1 AS DECIMAL(20,0)) AS mult, 0 AS depth FROM parts WHERE part_id = 1 "
        "UNION ALL "
        "SELECT e.child_id, CAST(t.mult * e.qty AS DECIMAL(20,0)), t.depth + 1 "
        "FROM tree t JOIN bom_edges e ON e.parent_id = t.part_id WHERE t.depth < 5) "
        "SELECT p_root.part_id AS root_id, CAST(SUM(t.mult * p.unit_cost) AS DECIMAL(20,2)) AS total_cost "
        "FROM parts p_root JOIN tree t ON 1 = 1 JOIN parts p ON p.part_id = t.part_id "
        "WHERE p_root.part_id = 1 GROUP BY p_root.part_id"
    )
    problem(
        28, 'bom-cost-rollup', 'Tổng chi phí định mức nguyên vật liệu (Recursive BOM)',
        'Bắt đầu từ sản phẩm gốc part_id = 1 (hệ số 1), bung cây bom_edges (tối đa độ sâu 5) để nhân dồn số lượng qty. '
        'Tính tổng chi phí = Σ(hệ số × unit_cost) theo UNION ALL (giữ mọi đường dẫn dùng chung linh kiện). Nếu không có part_id = 1, trả rỗng.',
        bom_schema, BOM_DATA, [('root_id', 'integer'), ('total_cost', 'decimal')],
        bom_ansi, bom_ansi.replace('UNION ALL', 'UNION'), eval_bom,
        tags=['recursive-cte', 'bom', 'cost-rollup'], difficulty='hard',
    )
    editorials[28] = 'UNION ALL giữ mọi nhánh trong DAG linh kiện (nếu 2 cụm cùng dùng part 3 thì phải cộng cả hai). Mutant dùng UNION sẽ gộp nhầm nhánh trùng.'

    # 29. Financial Ledger Reconciliation Discrepancies
    rec_schema = {
        'internal_ledger': [('tx_id', 'BIGINT'), ('amount', 'DECIMAL(20,2)')],
        'bank_settlement': [('tx_id', 'BIGINT'), ('amount', 'DECIMAL(20,2)')],
    }
    REC_DATA = [
        {'internal_ledger': [(1, D('10.00')), (2, D('20.00'))], 'bank_settlement': [(1, D('10.00')), (2, D('19.99')), (3, D('5.00'))]},
        {'internal_ledger': [(1, D('5.00'))], 'bank_settlement': [(1, D('5.00'))]},
        {'internal_ledger': [], 'bank_settlement': []},
        {'internal_ledger': [(9, D('100.00')), (10, D('0.00'))], 'bank_settlement': [(10, None)]},
        {'internal_ledger': [(1, None)], 'bank_settlement': [(1, D('1.00')), (2, D('2.00'))]},
    ]

    def eval_recon(d):
        inl = dict(d['internal_ledger'])
        bnk = dict(d['bank_settlement'])
        out = []
        for tx in sorted(set(inl) | set(bnk)):
            if tx not in bnk:
                out.append((tx, 'MISSING_BANK'))
            elif tx not in inl:
                out.append((tx, 'MISSING_INTERNAL'))
            elif inl[tx] != bnk[tx]:
                out.append((tx, 'AMOUNT_MISMATCH'))
        return out

    rec_sql = (
        "SELECT i.tx_id, 'MISSING_BANK' AS issue FROM internal_ledger i "
        "LEFT JOIN bank_settlement b ON b.tx_id = i.tx_id WHERE b.tx_id IS NULL "
        "UNION ALL "
        "SELECT b.tx_id, 'MISSING_INTERNAL' AS issue FROM bank_settlement b "
        "LEFT JOIN internal_ledger i ON i.tx_id = b.tx_id WHERE i.tx_id IS NULL "
        "UNION ALL "
        "SELECT i.tx_id, 'AMOUNT_MISMATCH' AS issue FROM internal_ledger i "
        "JOIN bank_settlement b ON b.tx_id = i.tx_id "
        "WHERE COALESCE(i.amount, -999999999) <> COALESCE(b.amount, -999999999) "
        "OR (i.amount IS NULL AND b.amount IS NOT NULL) OR (i.amount IS NOT NULL AND b.amount IS NULL)"
    )
    problem(
        29, 'reconciliation-discrepancies', 'Đối soát sổ cái nội bộ và ngân hàng',
        'Tìm mọi tx_id bị lệch giữa internal_ledger và bank_settlement (mỗi bảng duy nhất theo tx_id): '
        'MISSING_BANK (thiếu ở ngân hàng), MISSING_INTERNAL (thiếu ở nội bộ), hoặc AMOUNT_MISMATCH (khác amount, kể cả một bên NULL).',
        rec_schema, REC_DATA, [('tx_id', 'integer'), ('issue', 'text')],
        rec_sql, rec_sql.replace("OR (i.amount IS NULL AND b.amount IS NOT NULL) OR (i.amount IS NOT NULL AND b.amount IS NULL)", '').replace('COALESCE(i.amount, -999999999) <> COALESCE(b.amount, -999999999)', 'i.amount <> b.amount'),
        eval_recon, tags=['reconciliation', 'outer-join', 'null'], difficulty='medium',
    )
    editorials[29] = 'Tách rõ 3 loại sai lệch bằng UNION ALL (tránh phụ thuộc FULL OUTER JOIN không có trên MySQL). So sánh NULL tường minh để bắt lỗi khi một bên NULL.'

    # 30. Top-Two Salary Tiers per Department (with Ties)
    sal_schema = {'salaries': [('emp_id', 'BIGINT'), ('dept', 'VARCHAR(32)'), ('salary', 'DECIMAL(20,2)')]}
    SAL_DATA = [
        {'salaries': [(1, 'eng', D('100')), (2, 'eng', D('90')), (3, 'eng', D('90')), (4, 'eng', D('80')), (5, 'ops', D('70'))]},
        {'salaries': [(1, 'eng', D('50')), (2, 'eng', D('50')), (3, 'eng', D('50'))]},
        {'salaries': []},
        {'salaries': [(1, 'a', D('10')), (2, 'a', D('20')), (3, 'b', D('0')), (4, 'b', D('0')), (5, 'b', D('-1'))]},
        {'salaries': [(1, 'sec', D('120.50')), (2, 'sec', D('120.49')), (3, 'sec', D('120.48'))]},
    ]

    def eval_top2_dept(d):
        by_d = defaultdict(list)
        for eid, dept, sal in d['salaries']:
            by_d[dept].append((eid, sal))
        out = []
        for dept, rows in by_d.items():
            tiers = sorted({s for _, s in rows}, reverse=True)[:2]
            for eid, sal in rows:
                if sal in tiers:
                    out.append((dept, eid, sal))
        return out

    sal_sql = (
        "WITH ranked AS (SELECT dept, emp_id, salary, DENSE_RANK() OVER (PARTITION BY dept ORDER BY salary DESC) AS rnk FROM salaries) "
        "SELECT dept, emp_id, salary FROM ranked WHERE rnk <= 2"
    )
    problem(
        30, 'top-two-per-department', 'Hai mức lương cao nhất mỗi phòng ban',
        'Trả dept, emp_id, salary cho nhân viên thuộc hai mức lương khác nhau cao nhất trong từng phòng ban. '
        'Giữ toàn bộ nhân viên đồng hạng ở cả mức 1 và mức 2.',
        sal_schema, SAL_DATA, [('dept', 'text'), ('emp_id', 'integer'), ('salary', 'decimal')],
        sal_sql, sal_sql.replace('DENSE_RANK()', 'ROW_NUMBER()'), eval_top2_dept,
        tags=['window', 'dense-rank', 'top-n'], difficulty='medium',
    )
    editorials[30] = 'Dùng DENSE_RANK() PARTITION BY dept ORDER BY salary DESC để giữ mọi nhân viên đồng mức. Mutant dùng ROW_NUMBER() làm rơi người đồng hạng.'

    # 31. First-Order Instant Paid Rate (tie-broken by id)
    fo_schema = {'cust_orders': [('id', 'BIGINT'), ('customer_id', 'BIGINT'), ('ordered_on', 'DATE'), ('status', 'VARCHAR(24)')]}
    FO_DATA = [
        {'cust_orders': [(1, 1, '2026-01-01', 'paid'), (2, 1, '2026-01-02', 'pending'), (3, 2, '2026-01-01', 'pending')]},
        {'cust_orders': [(10, 1, '2026-01-01', 'paid'), (9, 1, '2026-01-01', 'pending'), (11, 2, '2026-01-02', 'paid')]},
        {'cust_orders': []},
        {'cust_orders': [(1, 5, '2026-02-01', 'failed'), (2, 6, '2026-02-01', 'paid'), (3, 7, '2026-02-01', 'paid')]},
        {'cust_orders': [(1, 1, '2026-03-01', 'pending')]},
    ]

    def eval_first_order(d):
        if not d['cust_orders']:
            return []
        by_c = defaultdict(list)
        for row in d['cust_orders']:
            by_c[row[1]].append(row)
        firsts = [min(rows, key=lambda r: (r[2], r[0])) for rows in by_c.values()]
        paid = sum(1 for r in firsts if r[3] == 'paid')
        pct = (D(paid) * 100 / D(len(firsts))).quantize(D('.01'), rounding=ROUND_HALF_UP)
        return [(len(firsts), pct)]

    fo_sql = (
        "WITH firsts AS (SELECT status, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY ordered_on ASC, id ASC) AS rn FROM cust_orders) "
        "SELECT COUNT(*) AS customers, CAST(SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS paid_pct "
        "FROM firsts WHERE rn = 1 HAVING COUNT(*) > 0"
    )
    problem(
        31, 'first-order-share', 'Tỷ lệ thanh toán ngay ở đơn hàng đầu tiên',
        'Với mỗi customer_id, đơn đầu tiên được xác định theo ordered_on tăng dần, nếu trùng ngày chọn id nhỏ nhất. '
        'Trả customers (số khách) và paid_pct (tỷ lệ phần trăm đơn đầu tiên có status = paid, làm tròn 2 chữ số). Bảng rỗng thì trả rỗng.',
        fo_schema, FO_DATA, [('customers', 'integer'), ('paid_pct', 'decimal')],
        fo_sql, fo_sql.replace('id ASC', 'id DESC'), eval_first_order,
        tags=['row-number', 'first-value', 'tie-breaker'], difficulty='medium',
    )
    editorials[31] = 'ROW_NUMBER phân vùng theo customer_id, sắp (ordered_on ASC, id ASC). Tie-breaker id DESC sẽ lấy sai đơn khi khách tạo nhiều đơn trong cùng ngày.'

    # 32. SLA Breach Rate per Queue (NULL closed_at counts as breached)
    sla_schema = {'tickets': [('id', 'BIGINT'), ('queue', 'VARCHAR(32)'), ('minutes_open', 'BIGINT'), ('sla_limit', 'BIGINT'), ('closed', 'VARCHAR(8)')]}
    SLA_DATA = [
        {'tickets': [(1, 'billing', 30, 60, 'yes'), (2, 'billing', 61, 60, 'yes'), (3, 'infra', 10, 30, 'no')]},
        {'tickets': [(1, 'sec', 60, 60, 'yes'), (2, 'sec', 61, 60, 'yes'), (3, 'sec', None, 60, 'no')]},
        {'tickets': []},
        {'tickets': [(1, 'vip', 5, 15, 'yes'), (2, 'vip', 15, 15, 'yes')]},
        {'tickets': [(1, 'core', 100, 30, 'no'), (2, 'core', 20, 30, 'yes'), (3, 'core', 31, 30, 'yes')]},
    ]

    def eval_sla(d):
        by_q = defaultdict(list)
        for row in d['tickets']:
            by_q[row[1]].append(row)
        out = []
        for q, rows in by_q.items():
            breached = sum(1 for _, _, mins, lim, closed in rows if closed != 'yes' or mins is None or mins > lim)
            pct = (D(breached) * 100 / D(len(rows))).quantize(D('.01'), rounding=ROUND_HALF_UP)
            out.append((q, breached, pct))
        return out

    sla_sql = (
        "SELECT queue, "
        "SUM(CASE WHEN closed <> 'yes' OR minutes_open IS NULL OR minutes_open > sla_limit THEN 1 ELSE 0 END) AS breached, "
        "CAST(SUM(CASE WHEN closed <> 'yes' OR minutes_open IS NULL OR minutes_open > sla_limit THEN 1 ELSE 0 END) * 100.0 / COUNT(*) AS DECIMAL(10,2)) AS breach_pct "
        "FROM tickets GROUP BY queue"
    )
    problem(
        32, 'sla-breach-minutes', 'Tỷ lệ vi phạm SLA theo hàng đợi hỗ trợ',
        'Một ticket bị tính vi phạm SLA nếu closed khác yes, hoặc minutes_open là NULL, hoặc minutes_open lớn hơn nghiêm ngặt sla_limit. '
        'Đúng bằng sla_limit vẫn đạt. Trả queue, breached và breach_pct làm tròn 2 chữ số.',
        sla_schema, SLA_DATA, [('queue', 'text'), ('breached', 'integer'), ('breach_pct', 'decimal')],
        sla_sql, sla_sql.replace('minutes_open > sla_limit', 'minutes_open >= sla_limit'), eval_sla,
        tags=['sla', 'case-when', 'boundary'], difficulty='medium',
    )
    editorials[32] = 'Biên > sla_limit giữ các ticket hoàn tất đúng hạn. Kiểm tra cả closed <> yes và minutes_open IS NULL để không bỏ sót ticket chưa đóng.'

    return editorials
