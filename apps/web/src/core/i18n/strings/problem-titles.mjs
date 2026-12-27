import { getLocale } from '../i18n.mjs';

/**
 * English display titles for problems whose canonical `problem.json` title is Vietnamese.
 * Keeps backend schemas untouched while eliminating Vietnamese leaks in EN mode.
 */
export const EN_PROBLEM_TITLES = Object.freeze({
    // Algorithms (32)
    'Tổng kiện hàng tại các kho': 'Warehouse Package Totals',
    'Ghép lịch giao hàng': 'Merge Delivery Windows',
    'Đường đi trong mạng trạm': 'Shortest Station Route',
    'Chọn lô hàng theo ngân sách': 'Budget Batch Selection',
    'Cặp giá trị đạt mục tiêu': 'Target Sum Pair Indices',
    'Đoạn mã không lặp dài nhất': 'Longest Unique Code Segment',
    'Gộp hai dãy đã sắp': 'Merge Two Sorted Arrays',
    'Tìm ngưỡng đầu tiên': 'Find First Threshold',
    'Nhóm mã cùng thành phần': 'Connected Code Components',
    'Đếm và đánh dấu vùng bản đồ': 'Count and Mark Map Regions',
    'Chi phí đường trên lưới': 'Minimum Grid Path Cost',
    'Kiểm tra ngoặc nhiệm vụ': 'Validate Task Brackets',
    'Đảo danh sách liên kết': 'Reverse Linked List',
    'Ghép danh sách công việc': 'Merge Sorted Task Lists',
    'Chiều sâu cây tuyến': 'Route Tree Maximum Depth',
    'Duyệt cây theo tầng': 'Binary Tree Level Order',
    'Bộ nhớ đệm dung lượng giới hạn': 'Bounded LRU Cache',
    'Hàng đợi có truy vấn nhỏ nhất': 'Minimum-Query Queue',
    'Bộ đếm theo cửa sổ thời gian': 'Sliding Window Counter',
    'Danh bạ tiền tố': 'Prefix Directory (Trie)',
    'Lượng nước mưa giữ lại': 'Trapping Rain Water',
    'Hình chữ nhật lớn nhất trong biểu đồ cột': 'Largest Rectangle in Histogram',
    'Khoảng cách chỉnh sửa Levenshtein': 'Levenshtein Edit Distance',
    'Dãy con tăng nghiêm ngặt dài nhất': 'Longest Strictly Increasing Subsequence',
    'Số đồng xu ít nhất để đạt mục tiêu': 'Minimum Coin Change',
    'Thứ tự học môn có thứ tự từ điển nhỏ nhất': 'Lexicographically Smallest Course Order',
    'Độ trễ đường truyền ngắn nhất (Dijkstra 64-bit)': 'Shortest Network Latency (64-bit Dijkstra)',
    'Số phòng họp tối thiểu (Sweep Line)': 'Minimum Meeting Rooms (Sweep Line)',
    'Tách chuỗi theo từ điển': 'Dictionary Word Break',
    'Cụm mạng phân tán (Union-Find / DSU)': 'Distributed Network Clusters (DSU)',
    'Bộ giới hạn tốc độ Token Bucket': 'Token Bucket Rate Limiter',
    'Tổng đường đi lớn nhất trong cây nhị phân': 'Binary Tree Maximum Path Sum',

    // SQL (32)
    'Đơn hàng đã thanh toán': 'Paid Orders Filter',
    'Danh sách tên sản phẩm': 'Distinct Product Names',
    'Doanh thu đã thu theo cửa hàng': 'Collected Revenue by Store',
    'Khách hàng chưa có đơn': 'Customers Without Orders',
    'Đếm đơn và số tiền đã biết': 'Count Orders and Known Amounts',
    'Doanh thu theo năm và tháng': 'Monthly Revenue by Year',
    'Đơn có giá trị cao hơn trung bình': 'Above-Average Order Value',
    'Sản phẩm được bán ở nhiều khu vực': 'Multi-Region Products',
    'Xếp hạng doanh số liên tục': 'Dense Sales Ranking',
    'Giao dịch mới nhất của tài khoản': 'Latest Transaction per Account',
    'Tổng giao dịch cộng dồn': 'Running Transaction Total',
    'So với tháng liền trước': 'Month-over-Month Comparison',
    'Hai nhóm doanh số cao nhất': 'Top Two Sales Categories',
    'Mua đủ nhóm hàng yêu cầu': 'Purchased All Required Categories',
    'Cặp mặt hàng cùng đơn': 'Co-Purchased Item Pairs',
    'Tài khoản chưa hoạt động trong ba mươi ngày': 'Accounts Inactive for 30 Days',
    'Tỷ lệ hoàn tất theo nhóm': 'Completion Rate by Group',
    'Mã đã được dùng nhiều lần': 'Duplicate Code Usage',
    'Chuỗi cấp quản lý có giới hạn': 'Bounded Management Hierarchy',
    'Gộp báo cáo từ hai nguồn': 'Union Two Reporting Sources',
    'Chuỗi ngày đăng nhập liên tiếp dài nhất': 'Longest Consecutive Login Streak',
    'Đếm số phiên truy cập (30 phút không hoạt động)': 'Session Count (30-Min Inactivity Gap)',
    'Doanh thu trượt đúng 3 ngày lịch': 'Exact 3-Calendar-Day Rolling Revenue',
    'Tỷ lệ giữ chân cohort tháng kế tiếp (M+1)': 'Next-Month Cohort Retention (M+1)',
    'Tăng trưởng doanh thu theo năm (YoY)': 'Year-over-Year Revenue Growth (YoY)',
    'Phễu chuyển đổi theo kênh (Conditional Pivot)': 'Channel Conversion Funnel (Conditional Pivot)',
    'Trung vị giá trị đơn hàng theo cửa hàng': 'Median Order Value by Store',
    'Tổng chi phí định mức nguyên vật liệu (Recursive BOM)': 'Total Bill of Materials Cost (Recursive BOM)',
    'Đối soát sổ cái nội bộ và ngân hàng': 'Internal Ledger vs Bank Reconciliation',
    'Hai mức lương cao nhất mỗi phòng ban': 'Top Two Salaries per Department',
    'Tỷ lệ thanh toán ngay ở đơn hàng đầu tiên': 'First-Order Immediate Payment Rate',
    'Tỷ lệ vi phạm SLA theo hàng đợi hỗ trợ': 'SLA Breach Rate by Support Queue',

    // Design Patterns (15)
    'Factory Method: Điều phối vận tải đa phương thức': 'Factory Method: Multimodal Logistics Dispatch',
    'Abstract Factory: Bộ hạ tầng đa đám mây': 'Abstract Factory: Multi-Cloud Infrastructure Kit',
    'Builder: Trình dựng truy vấn bất biến': 'Builder: Immutable Query Pipeline',
    'Prototype: Nhân bản sâu môi trường sandbox': 'Prototype: Deep Sandbox Snapshot Cloning',
    'Adapter: Tích hợp sổ cái XML kế thừa': 'Adapter: Legacy XML Ledger Integration',
    'Decorator: Luồng dữ liệu Telemetry xếp lớp tùy ý': 'Decorator: Composable Telemetry Stream',
    'Proxy: Kho bí mật khởi tạo trễ & kiểm soát truy cập': 'Proxy: Lazy Secret Vault & Access Control',
    'Composite: Cây phân quyền và ngân sách tổ chức': 'Composite: Org Permissions & Budget Tree',
    'Facade: Điều phối thanh toán đa dịch vụ có hoàn tác': 'Facade: Multi-Service Checkout Orchestrator',
    'Strategy: Động cơ tính giá linh hoạt': 'Strategy: Dynamic Pricing Engine',
    'Observer: Bảng giá thị trường an toàn khi hủy đăng ký giữa sự kiện': 'Observer: Reentrant-Safe Market Ticker',
    'Command: Trình soạn thảo giao dịch với Undo/Redo': 'Command: Transactional Editor with Undo/Redo',
    'State: Vòng đời đơn hàng với máy trạng thái đa hình': 'State: Polymorphic Order Lifecycle',
    'Chain of Responsibility: Đường ống Middleware bảo vệ API': 'Chain of Responsibility: API Security Middleware Pipeline',
    'Circuit Breaker: Bộ ngắt mạch bảo vệ dịch vụ thượng nguồn': 'Circuit Breaker: Upstream Resilience Guard',
});

export function displayProblemTitle(rawTitle, locale = getLocale()) {
    const text = String(rawTitle || '');
    if (locale !== 'en') return text;
    return Object.hasOwn(EN_PROBLEM_TITLES, text) ? EN_PROBLEM_TITLES[text] : text;
}
