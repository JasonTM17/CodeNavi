/**
 * Vietnamese display copy for Design Pattern Studio blueprint, hints and
 * trade-off cards. The build wraps every entry as `{ vi, en }`, taking the
 * English string from the canonical pack so the two languages cannot drift.
 * Keys are aligned by index with the pack's `tradeoffs.pros/cons` and
 * `antiPattern.symptoms` arrays.
 */
export const patternDisplayVi = {
    '01-factory-method-logistics': {
        antiPattern: {
            name: 'Switch khởi tạo nguyên khối',
            smell: 'LogisticsCreator rẽ nhánh theo chuỗi mode và khởi tạo trực tiếp các lớp vận tải cụ thể',
            symptoms: [
                'Vi phạm Nguyên lý Open/Closed khi thêm phương thức vận tải mới',
                'Phụ thuộc chặt vào mọi lớp Transport cụ thể',
            ],
        },
        tradeoffs: {
            whenToUse: 'Khi framework hoặc lớp điều phối không thể biết trước lớp sản phẩm cụ thể cần khởi tạo.',
            pros: [
                'Thêm phương thức vận tải mới không cần sửa LogisticsCreator',
                'Cô lập việc tạo sản phẩm trong các lớp con',
            ],
            cons: ['Mỗi biến thể sản phẩm cần thêm một lớp creator con'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Các creator Road, Sea và Air tính đúng báo giá giao hàng.',
            },
            phaseB: {
                title: 'Phase B: Bất biến vòng đời Factory',
                description: 'Gọi createTransport() lặp lại tạo ra các instance Transport độc lập.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra mở rộng OCP',
                description: 'Cắm creator DroneLogistics mới mà không sửa mã lời giải.',
            },
        },
    },
    '02-abstract-factory-cloud-kit': {
        antiPattern: {
            name: 'Switch theo nhà cung cấp & trộn họ sản phẩm',
            smell: 'InfraProvisioner rẽ nhánh theo chuỗi provider và khởi tạo trực tiếp tài nguyên cloud cụ thể',
        },
        tradeoffs: {
            whenToUse: 'Khi client cần các họ sản phẩm liên quan mà không phụ thuộc vào lớp cụ thể của chúng.',
            pros: [
                'Đảm bảo tương thích giữa các sản phẩm cùng họ nhà cung cấp',
                'Cô lập SDK cloud cụ thể khỏi lớp điều phối',
            ],
            cons: ['Thêm loại sản phẩm mới phải cập nhật interface CloudFactory'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Factory AWS và GCP cấp đúng mô tả VM và bucket tương ứng.',
            },
            phaseB: {
                title: 'Phase B: Bất biến nhất quán họ sản phẩm',
                description: 'Sản phẩm từ mỗi factory thuộc cùng một họ nhà cung cấp.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra mở rộng OCP',
                description: 'Tiêm AzureCloudFactory vào InfraProvisioner mà không sửa mã lời giải.',
            },
        },
    },
    '03-builder-query-pipeline': {
        antiPattern: {
            name: 'Constructor lồng nhau & sản phẩm có thể biến đổi',
            smell: 'Các trường công khai có thể ghi của QuerySpec cho phép tạo truy vấn dở dang không nhất quán',
        },
        tradeoffs: {
            whenToUse: 'Khi cần dựng đối tượng phức tạp với các mệnh đề tùy chọn và ràng buộc bất biến.',
            pros: [
                'Tách quá trình dựng từng bước khỏi biểu diễn sản phẩm bất biến',
                'Kiểm tra hợp lệ trước khi tạo sản phẩm',
            ],
            cons: ['Thêm mã boilerplate builder cho các struct đơn giản'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Builder fluent tạo ra đúng chuỗi SQL.',
            },
            phaseB: {
                title: 'Phase B: Cô lập ảnh chụp & kiểm tra hợp lệ',
                description: 'Reset/thay đổi builder không làm đổi QuerySpec đã dựng trước đó và từ chối khi thiếu bảng.',
            },
            phaseC: {
                title: 'Phase C: Mở rộng Director & Builder tùy chỉnh (OCP)',
                description: 'AuditDirector bên ngoài kết hợp với lớp con QueryBuilder mà không sửa mã lời giải.',
            },
        },
    },
    '04-prototype-sandbox-snapshot': {
        antiPattern: {
            name: 'Switch theo template & sao chép nông',
            smell: 'Registry rẽ nhánh theo khóa template và chia sẻ collection có thể biến đổi giữa các bản sao',
        },
        tradeoffs: {
            whenToUse: 'Khi tạo đối tượng cấu hình sẵn bằng sao chép rẻ hơn hoặc dễ mở rộng hơn lớp con factory.',
            pros: [
                'Tránh bùng nổ lớp con khi sao chép đồ thị đã cấu hình sẵn',
                'Loại bỏ việc hardcode tên template trong registry',
            ],
            cons: ['Cần cài đặt sao chép sâu cẩn thận cho collection lồng nhau'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Registry tạo bản sao prototype và định dạng mô tả môi trường/ổ đĩa đã sắp xếp.',
            },
            phaseB: {
                title: 'Phase B: Bất biến cô lập sao chép sâu',
                description: 'Thay đổi bản sao không bao giờ ảnh hưởng prototype hay bản sao anh em.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra mở rộng OCP',
                description: 'Đăng ký prototype WasmProfile tùy chỉnh vào SnapshotRegistry.',
            },
        },
    },
    '05-adapter-legacy-ledger': {
        antiPattern: {
            name: 'Phụ thuộc giao thức tuyến tính',
            smell: 'BillingService dựng XML legacy trực tiếp kèm rẽ nhánh theo loại',
        },
        tradeoffs: {
            whenToUse: 'Khi cần tích hợp giao diện legacy hoặc bên thứ ba không tương thích sau một cổng domain gọn gàng.',
            pros: [
                'Giữ nguyên sổ cái legacy không cần sửa',
                'Cho phép BillingService nhận mọi PaymentProcessor hiện đại',
            ],
            cons: ['Tăng thêm một lớp adapter trung gian'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Adapter chuyển charge() sang LegacyXmlLedger.postEntry() và lan truyền trạng thái.',
            },
            phaseB: {
                title: 'Phase B: Bất biến giám sát Adapter & chặn lỗi',
                description: 'Khoản trừ không hợp lệ không bao giờ gọi LegacyXmlLedger.postEntry().',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra PaymentProcessor hiện đại (OCP)',
                description: 'Cắm ModernRestProcessor mới vào BillingService.',
            },
        },
    },
    '06-decorator-telemetry-stream': {
        antiPattern: {
            name: 'Bùng nổ cờ boolean',
            smell: 'Một lớp duy nhất dùng cờ boolean và điều kiện thay vì bọc đệ quy',
        },
        tradeoffs: {
            whenToUse: 'Khi cần gắn trách nhiệm động theo mọi tổ hợp và thứ tự.',
            pros: [
                'Hỗ trợ xếp lớp tùy ý lúc chạy và lặp lớp',
                'Giữ nguyên hợp đồng DataStream đồng nhất',
            ],
            cons: ['Chuỗi decorator sâu có thể làm stack trace khó đọc'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Decorator đơn và xếp lớp biến đổi payload chính xác.',
            },
            phaseB: {
                title: 'Phase B: Bất biến tổ hợp tùy ý & bọc kép',
                description: 'Hỗ trợ decorator lặp lại và thứ tự khác nhau.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra AuditTagDecorator tùy chỉnh (OCP)',
                description: 'Bọc decorator lời giải bên trong và ngoài AuditTagDecorator mới.',
            },
        },
    },
    '07-proxy-lazy-vault': {
        antiPattern: {
            name: 'Client hăng hái nhưng thiếu bảo vệ',
            smell: 'VaultClient khởi tạo RealSecretVault ngay lập tức mà không kiểm tra RBAC',
        },
        tradeoffs: {
            whenToUse: 'Khi cần kiểm soát truy cập hoặc trì hoãn việc tạo tài nguyên nặng một cách trong suốt sau cùng interface.',
            pros: [
                'Trì hoãn khởi tạo vault đắt đỏ đến lần truy cập được phép đầu tiên',
                'Thực thi RBAC trong suốt phía sau SecretVault',
            ],
            cons: ['Thêm vòng đời lớp bọc proxy cần nối dây'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Vai trò được phép đọc secret; vai trò không được phép nhận ACCESS_DENIED.',
            },
            phaseB: {
                title: 'Phase B: Bất biến khởi tạo lười & nạp một lần',
                description: 'Không nạp khi dựng proxy hoặc bị từ chối; đúng 1 lần nạp qua nhiều lần đọc hợp lệ.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra SpySecretVault (OCP)',
                description: 'Tiêm SpySecretVault tùy chỉnh vào VaultProxy và VaultClient.',
            },
        },
    },
    '08-composite-org-permissions': {
        antiPattern: {
            name: 'Duyệt cây bằng tag phân biệt',
            smell: 'Calculator rẽ nhánh theo tag lá hay composite',
        },
        tradeoffs: {
            whenToUse: 'Khi mô hình hóa phân cấp bộ phận lồng nhau với thao tác đồng nhất.',
            pros: [
                'Đối xử đồng nhất lá và phòng ban lồng nhau',
                'Không cần rẽ nhánh theo loại khi thêm kiểu nút mới',
            ],
            cons: ['Khó hạn chế loại nút con cụ thể tại thời điểm biên dịch'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Tính ngân sách lồng 3 cấp và quyền đệ quy.',
            },
            phaseB: {
                title: 'Phase B: Bất biến composite rỗng & xóa động',
                description: 'Composite rỗng trả 0/false và remove() cập nhật tổng hợp ngay lập tức.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra ContractorNode (OCP)',
                description: 'Thêm ContractorNode mới cài OrgNode vào DepartmentComposite.',
            },
        },
    },
    '09-facade-checkout-orchestrator': {
        antiPattern: {
            name: 'Hệ thống con phân tán trong controller',
            smell: 'StorefrontController trực tiếp dựng và điều phối 3 hệ thống con',
        },
        tradeoffs: {
            whenToUse: 'Khi client cần một điểm vào đơn giản, phối hợp giao dịch trên nhiều hệ thống con.',
            pros: [
                'Đơn giản hóa API controller và tập trung chính sách rollback',
                'Ẩn thứ tự gọi các hệ thống con',
            ],
            cons: ['Có thể phình thành god-object nếu không bám sát một quy trình'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Luồng thành công và xử lý hết hàng hoạt động end-to-end.',
            },
            phaseB: {
                title: 'Phase B: Bất biến rollback bù trừ',
                description: 'Thanh toán thất bại giải phóng hàng đã giữ và không tạo nhãn vận chuyển.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra tiêm hệ thống con tùy chỉnh (OCP)',
                description: 'Tiêm ShippingLabeler/PaymentGateway giả lập vào CheckoutFacade.',
            },
        },
    },
    '10-strategy-dynamic-pricing': {
        antiPattern: {
            name: 'Rẽ nhánh bảng giá hardcode',
            smell: 'CartPricer rẽ nhánh theo chuỗi hạng thành viên',
        },
        tradeoffs: {
            whenToUse: 'Khi lớp cần hoán đổi thuật toán lúc chạy.',
            pros: [
                'Hoán đổi thuật toán giá lúc chạy mà không sửa CartPricer',
                'Mỗi chính sách giá có thể kiểm thử độc lập',
            ],
            cons: ['Client phải chọn hoặc tiêm strategy mong muốn'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Các strategy Regular, Bulk và VIP tính đúng tổng số nguyên.',
            },
            phaseB: {
                title: 'Phase B: Bất biến hoán đổi động',
                description: 'Đổi strategy trên cùng instance CartPricer cập nhật báo giá ngay lập tức.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra FlashSaleStrategy (OCP)',
                description: 'Cắm FlashSaleStrategy mới vào CartPricer.',
            },
        },
    },
    '11-observer-market-ticker': {
        antiPattern: {
            name: 'Listener cụ thể gắn chặt & duyệt không an toàn',
            smell: 'Ticker kiểm tra loại listener hoặc thay đổi collection đang duyệt',
        },
        tradeoffs: {
            whenToUse: 'Khi nhiều listener độc lập phản ứng với thay đổi trạng thái và có thể đăng ký/hủy động.',
            pros: [
                'Tách publisher khỏi các kiểu subscriber',
                'Duyệt trên ảnh chụp tránh bỏ lỡ thông báo khi hủy giữa lúc phát',
            ],
            cons: ['Sao chép ảnh chụp tốn thêm O(N) mỗi lần phát'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng & chống trùng',
                description: 'Observer nhận cập nhật đúng thứ tự và đăng ký trùng chỉ nhận một lần.',
            },
            phaseB: {
                title: 'Phase B: Bất biến hủy giữa lúc phát',
                description: 'Hủy đăng ký khi đang phát không bỏ qua observer kế tiếp và chặn sự kiện tương lai.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra SpyObserver (OCP)',
                description: 'Đăng ký SpyObserver mới vào MarketTicker.',
            },
        },
    },
    '12-command-transactional-editor': {
        antiPattern: {
            name: 'Switch điều phối lệnh & redo stack cũ',
            smell: 'History rẽ nhánh theo chuỗi thao tác thay vì đối tượng Command đa hình',
        },
        tradeoffs: {
            whenToUse: 'Khi thao tác cần được xếp hàng, ghi log hoặc hoàn tác/làm lại sạch sẽ.',
            pros: [
                'Hỗ trợ undo/redo giao dịch và xếp hàng macro',
                'Invoker tách hoàn toàn khỏi thao tác sửa cụ thể',
            ],
            cons: ['Mỗi hành động cần một lớp command'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Append, Replace, Undo và Redo tạo đúng trạng thái tài liệu.',
            },
            phaseB: {
                title: 'Phase B: Bất biến vô hiệu redo & underflow',
                description: 'Chạy lệnh mới sau undo xóa redo stack; undo/redo khi rỗng trả false.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra UppercaseCommand (OCP)',
                description: 'Chạy UppercaseCommand mới qua CommandHistory với undo và redo.',
            },
        },
    },
    '13-state-order-lifecycle': {
        antiPattern: {
            name: 'Switch theo chuỗi trạng thái',
            smell: 'OrderContext rẽ nhánh theo chuỗi status trong mọi phương thức chuyển trạng thái',
        },
        tradeoffs: {
            whenToUse: 'Khi hành vi đối tượng thay đổi mạnh theo trạng thái vòng đời.',
            pros: [
                'Loại bỏ câu lệnh switch trạng thái trong các bước chuyển',
                'Khai báo rõ chuyển trạng thái không hợp lệ cho từng lớp trạng thái',
            ],
            cons: ['Tăng số lớp trạng thái'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Các bước chuyển trạng thái đơn hàng hợp lệ thành công.',
            },
            phaseB: {
                title: 'Phase B: Bất biến từ chối chuyển trạng thái sai',
                description: 'Chuyển trạng thái không hợp lệ trả false và giữ nguyên trạng thái hiện tại.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra OnHoldState (OCP)',
                description: 'Tiêm OnHoldState tùy chỉnh vào OrderContext.',
            },
        },
    },
    '14-chain-middleware-guard': {
        antiPattern: {
            name: 'Kim tự tháp kiểm tra lồng nhau',
            smell: 'Khối if/else thủ tục cố định không cho phép đổi thứ tự động hoặc dừng sớm',
        },
        tradeoffs: {
            whenToUse: 'Khi request đi qua một chuỗi guard/bộ xử lý có thể mở rộng và sắp xếp lại.',
            pros: [
                'Có thể chèn hoặc đổi thứ tự handler động',
                'Dừng ngay lập tức khi bị từ chối',
            ],
            cons: ['Luồng request trải qua nhiều đối tượng handler'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Tương đương chức năng',
                description: 'Chuỗi kiểm tra auth, rate limit và vai trò theo đúng thứ tự.',
            },
            phaseB: {
                title: 'Phase B: Bất biến dừng sớm & đổi thứ tự',
                description: 'Request bị từ chối dừng các handler phía sau; đổi thứ tự làm đổi độ ưu tiên.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra AuditHeaderMiddleware (OCP)',
                description: 'Chèn AuditHeaderMiddleware mới vào chuỗi và kiểm tra dừng sớm.',
            },
        },
    },
    '15-circuit-breaker-resilience': {
        antiPattern: {
            name: 'Điều kiện breaker nguyên khối',
            smell: 'Một execute() duy nhất rẽ nhánh theo chuỗi trạng thái với lỗi cooldown tinh vi',
        },
        tradeoffs: {
            whenToUse: 'Tại ranh giới dịch vụ từ xa không ổn định để fail fast và phục hồi êm.',
            pros: [
                'Tách rõ các chuyển trạng thái Closed, Open và Half-Open',
                'Ngăn retry dây chuyền vào upstream đang suy giảm',
            ],
            cons: ['Cần tiêm đồng hồ/timestamp cẩn thận để kiểm thử tất định'],
        },
        phases: {
            phaseA: {
                title: 'Phase A: Closed -> Open -> HalfOpen -> Closed',
                description: 'Mở mạch sau ngưỡng lỗi và phục hồi sau cooldown.',
            },
            phaseB: {
                title: 'Phase B: Bất biến dừng sớm & mở lại Half-Open',
                description: 'OPEN không gọi upstream trước cooldown; probe HALF_OPEN thất bại reset toàn bộ cooldown.',
            },
            phaseC: {
                title: 'Phase C: Kiểm tra FlakyUpstream (OCP)',
                description: 'Cắm FlakyUpstream mới vào CircuitBreaker và kiểm tra phục hồi toàn bộ vòng đời.',
            },
        },
    },
};
