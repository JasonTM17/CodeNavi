export const structuralPacks = [
  {
    slug: '05-adapter-legacy-ledger',
    title: 'Adapter: Tích hợp sổ cái XML kế thừa',
    difficulty: 'easy',
    tags: ['design-pattern', 'structural', 'adapter', 'ocp'],
    statement: {
      vi: '`BillingService` hiện đang rẽ nhánh `if/else` và tự ghép XML để gọi `LegacyXmlLedger::postEntry(xml)`. Hãy tái cấu trúc theo **Adapter**:\n- Target interface: `PaymentProcessor` (`charge(accountId, cents)`).\n- Adaptee giữ nguyên: `LegacyXmlLedger` (`postEntry(xml)` trả về `"OK:<tx>"` hoặc `"ERR:<msg>"`).\n- Adapter: `LegacyLedgerAdapter` chuyển đổi `charge(accountId, cents)` sang XML `"<entry account=\'<id>\' cents=\'<n>\'/>"`, từ chối `cents <= 0` bằng `"REJECTED"` trước khi gọi sổ cái.\n- Client `BillingService` chỉ phụ thuộc `PaymentProcessor`.',
      en: 'Refactor `BillingService` to **Adapter**: `PaymentProcessor` target interface (`charge(accountId, cents)`), `LegacyLedgerAdapter` wrapping `LegacyXmlLedger.postEntry(xml)`, and `BillingService` decoupled from `LegacyXmlLedger`.',
    },
    samples: [{ input: { accountId: 'acc-1', cents: 2500 }, expected: 'OK:<entry account=\'acc-1\' cents=\'2500\'/>' }],
    testcases: [
      { id: 'case-01', input: { accountId: 'acc-1', cents: 2500 }, expected: 'OK:acc-1:2500', hidden: false },
      { id: 'case-02', input: { accountId: 'acc-2', cents: 0 }, expected: 'REJECTED', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'adapter-legacy-ledger',
      patternName: 'Adapter',
      patternFamily: 'structural',
      antiPattern: { name: 'Inline Protocol Coupling', smell: 'BillingService builds legacy XML inline with type branches' },
      umlGraph: {
        nodes: [
          { id: 'PaymentProcessor', label: 'PaymentProcessor', stereotype: 'interface' },
          { id: 'LegacyXmlLedger', label: 'LegacyXmlLedger' },
          { id: 'LegacyLedgerAdapter', label: 'LegacyLedgerAdapter' },
          { id: 'BillingService', label: 'BillingService' },
        ],
        edges: [
          { from: 'LegacyLedgerAdapter', to: 'PaymentProcessor', kind: 'implements' },
          { from: 'LegacyLedgerAdapter', to: 'LegacyXmlLedger', kind: 'uses' },
          { from: 'BillingService', to: 'PaymentProcessor', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'BillingService', to: 'PaymentProcessor', message: 'charge(accountId, cents)' },
        { step: 2, from: 'LegacyLedgerAdapter', to: 'LegacyXmlLedger', message: 'postEntry(xmlPayload)' },
      ],
      tradeoffs: {
        pros: ['Keeps legacy ledger untouched', 'Allows BillingService to accept any modern PaymentProcessor'],
        cons: ['Adds an adapter indirection layer'],
        whenToUse: 'When integrating an incompatible legacy or third-party interface behind a clean domain port.',
      },
      structuralRules: [
        {
          id: 'declare-adapter-types',
          kind: 'require_declarations',
          abstractOrInterface: ['PaymentProcessor'],
          classes: ['PaymentProcessor', 'LegacyXmlLedger', 'LegacyLedgerAdapter', 'BillingService'],
          methods: [
            { name: 'charge', owner: 'PaymentProcessor' },
            { name: 'postEntry', owner: 'LegacyXmlLedger' },
            { name: 'bill', owner: 'BillingService' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-gateway-switch', kind: 'forbid_type_dispatch', targets: ['BillingService'] },
        {
          id: 'billing-decoupled-from-legacy',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['BillingService'],
          forbiddenConcretes: ['LegacyXmlLedger', 'LegacyLedgerAdapter'],
        },
        {
          id: 'adapter-and-billing-delegate',
          kind: 'require_delegation',
          fromClasses: ['BillingService'],
          collaboratorTypes: ['PaymentProcessor'],
          delegatedMethods: ['charge'],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Adapter translates charge() to LegacyXmlLedger.postEntry() and propagates status.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
auto ledger = std::make_shared<LegacyXmlLedger>();
auto adapter = std::make_shared<LegacyLedgerAdapter>(ledger);
BillingService svc(adapter);
assertEq(svc.bill("acc-1", 2500), std::string("OK:<entry account='acc-1' cents='2500'/>"));
assertEq(svc.bill("acc-2", 0), std::string("REJECTED"));
`,
            },
            python: `
ledger = sub.LegacyXmlLedger()
svc = sub.BillingService(sub.LegacyLedgerAdapter(ledger))
assertEq(svc.bill("acc-1", 2500), "OK:<entry account='acc-1' cents='2500'/>")
assertEq(svc.bill("acc-2", 0), "REJECTED")
`,
            java: {
              body: `
LegacyXmlLedger ledger = new LegacyXmlLedger();
BillingService svc = new BillingService(new LegacyLedgerAdapter(ledger));
assertEq.accept(svc.bill("acc-1", 2500), "OK:<entry account='acc-1' cents='2500'/>");
assertEq.accept(svc.bill("acc-2", 0), "REJECTED");
`,
            },
            javascript: `
const ledger = new sub.LegacyXmlLedger();
const svc = new sub.BillingService(new sub.LegacyLedgerAdapter(ledger));
assertEq(svc.bill('acc-1', 2500), "OK:<entry account='acc-1' cents='2500'/>");
assertEq(svc.bill('acc-2', 0), 'REJECTED');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Adapter Spy & Guard Invariant',
          description: 'Invalid charges never hit LegacyXmlLedger.postEntry().',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
auto ledger = std::make_shared<LegacyXmlLedger>();
BillingService svc(std::make_shared<LegacyLedgerAdapter>(ledger));
assertEq(svc.bill("acc-neg", -50), std::string("REJECTED"));
assertEq(ledger->postedCount(), 0);
`,
            },
            python: `
ledger = sub.LegacyXmlLedger()
svc = sub.BillingService(sub.LegacyLedgerAdapter(ledger))
assertEq(svc.bill("acc-neg", -50), "REJECTED")
assertEq(ledger.postedCount(), 0)
`,
            java: {
              body: `
LegacyXmlLedger ledger = new LegacyXmlLedger();
BillingService svc = new BillingService(new LegacyLedgerAdapter(ledger));
assertEq.accept(svc.bill("acc-neg", -50), "REJECTED");
assertEq.accept(ledger.postedCount(), 0);
`,
            },
            javascript: `
const ledger = new sub.LegacyXmlLedger();
const svc = new sub.BillingService(new sub.LegacyLedgerAdapter(ledger));
assertEq(svc.bill('acc-neg', -50), 'REJECTED');
assertEq(ledger.postedCount(), 0);
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Modern PaymentProcessor Probe',
          description: 'Plugs a brand-new ModernRestProcessor into BillingService.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class ModernRestProcessor : public PaymentProcessor {
public:
    std::string charge(const std::string& accountId, int cents) override {
        return "REST:" + accountId + ":" + std::to_string(cents);
    }
};
`,
              body: `
BillingService svc(std::make_shared<ModernRestProcessor>());
assertEq(svc.bill("vip-9", 9900), std::string("REST:vip-9:9900"));
assertEq(svc.bill("vip-1", 100), std::string("REST:vip-1:100"));
`,
            },
            python: `
class ModernRestProcessor(sub.PaymentProcessor):
    def charge(self, accountId, cents):
        return f"REST:{accountId}:{cents}"

svc = sub.BillingService(ModernRestProcessor())
assertEq(svc.bill("vip-9", 9900), "REST:vip-9:9900")
assertEq(svc.bill("vip-1", 100), "REST:vip-1:100")
`,
            java: {
              decl: `
    static class ModernRestProcessor implements PaymentProcessor {
        public String charge(String accountId, int cents) { return "REST:" + accountId + ":" + cents; }
    }
`,
              body: `
BillingService svc = new BillingService(new ModernRestProcessor());
assertEq.accept(svc.bill("vip-9", 9900), "REST:vip-9:9900");
assertEq.accept(svc.bill("vip-1", 100), "REST:vip-1:100");
`,
            },
            javascript: `
class ModernRestProcessor extends sub.PaymentProcessor {
    charge(accountId, cents) { return \`REST:\${accountId}:\${cents}\`; }
}
const svc = new sub.BillingService(new ModernRestProcessor());
assertEq(svc.bill('vip-9', 9900), 'REST:vip-9:9900');
assertEq(svc.bill('vip-1', 100), 'REST:vip-1:100');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class LegacyXmlLedger {
    int count_ = 0;
public:
    std::string postEntry(const std::string& xml) { count_++; return "OK:" + xml; }
    int postedCount() const { return count_; }
};
class BillingService {
public:
    std::string bill(const std::string& mode, const std::string& acc, int cents) {
        if (mode == "legacy") { LegacyXmlLedger l; return l.postEntry("<entry account='" + acc + "' cents='" + std::to_string(cents) + "'/>"); }
        return "ERR";
    }
};
`,
      python: `class LegacyXmlLedger:
    def __init__(self): self._count = 0
    def postEntry(self, xml): self._count += 1; return "OK:" + xml
    def postedCount(self): return self._count

class BillingService:
    def bill(self, mode, acc, cents):
        if mode == "legacy":
            return LegacyXmlLedger().postEntry(f"<entry account='{acc}' cents='{cents}'/>")
        return "ERR"
`,
      java: `class LegacyXmlLedger {
    private int count = 0;
    public String postEntry(String xml) { count++; return "OK:" + xml; }
    public int postedCount() { return count; }
}
class BillingService {
    public String bill(String mode, String acc, int cents) {
        if ("legacy".equals(mode)) return new LegacyXmlLedger().postEntry("<entry account='" + acc + "' cents='" + cents + "'/>");
        return "ERR";
    }
}
`,
      javascript: `'use strict';
class LegacyXmlLedger {
    constructor() { this._count = 0; }
    postEntry(xml) { this._count++; return 'OK:' + xml; }
    postedCount() { return this._count; }
}
class BillingService {
    bill(mode, acc, cents) {
        if (mode === 'legacy') return new LegacyXmlLedger().postEntry(\`<entry account='\${acc}' cents='\${cents}'/>\`);
        return 'ERR';
    }
}
module.exports = { LegacyXmlLedger, BillingService };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

class PaymentProcessor {
public:
    virtual ~PaymentProcessor() = default;
    virtual std::string charge(const std::string& accountId, int cents) = 0;
};

class LegacyXmlLedger {
    int count_ = 0;
public:
    std::string postEntry(const std::string& xml) {
        count_++;
        return "OK:" + xml;
    }
    int postedCount() const { return count_; }
};

class LegacyLedgerAdapter : public PaymentProcessor {
    std::shared_ptr<LegacyXmlLedger> ledger_;
public:
    explicit LegacyLedgerAdapter(std::shared_ptr<LegacyXmlLedger> ledger) : ledger_(std::move(ledger)) {}
    std::string charge(const std::string& accountId, int cents) override {
        if (cents <= 0) return "REJECTED";
        std::string xml = "<entry account='" + accountId + "' cents='" + std::to_string(cents) + "'/>";
        return ledger_->postEntry(xml);
    }
};

class BillingService {
    std::shared_ptr<PaymentProcessor> processor_;
public:
    explicit BillingService(std::shared_ptr<PaymentProcessor> processor) : processor_(std::move(processor)) {}
    std::string bill(const std::string& accountId, int cents) {
        return processor_->charge(accountId, cents);
    }
};
`,
      python: `from abc import ABC, abstractmethod

class PaymentProcessor(ABC):
    @abstractmethod
    def charge(self, accountId, cents): raise NotImplementedError

class LegacyXmlLedger:
    def __init__(self): self._count = 0
    def postEntry(self, xml):
        self._count += 1
        return "OK:" + xml
    def postedCount(self): return self._count

class LegacyLedgerAdapter(PaymentProcessor):
    def __init__(self, ledger):
        self._ledger = ledger

    def charge(self, accountId, cents):
        if cents <= 0:
            return "REJECTED"
        xml = f"<entry account='{accountId}' cents='{cents}'/>"
        return self._ledger.postEntry(xml)

class BillingService:
    def __init__(self, processor):
        self._processor = processor

    def bill(self, accountId, cents):
        return self._processor.charge(accountId, cents)
`,
      java: `interface PaymentProcessor {
    String charge(String accountId, int cents);
}

class LegacyXmlLedger {
    private int count = 0;
    public String postEntry(String xml) {
        count++;
        return "OK:" + xml;
    }
    public int postedCount() { return count; }
}

class LegacyLedgerAdapter implements PaymentProcessor {
    private final LegacyXmlLedger ledger;
    public LegacyLedgerAdapter(LegacyXmlLedger ledger) { this.ledger = ledger; }
    public String charge(String accountId, int cents) {
        if (cents <= 0) return "REJECTED";
        String xml = "<entry account='" + accountId + "' cents='" + cents + "'/>";
        return ledger.postEntry(xml);
    }
}

class BillingService {
    private final PaymentProcessor processor;
    public BillingService(PaymentProcessor processor) { this.processor = processor; }
    public String bill(String accountId, int cents) { return processor.charge(accountId, cents); }
}
`,
      javascript: `'use strict';
class PaymentProcessor {
    charge() { throw new Error('Abstract'); }
}
class LegacyXmlLedger {
    constructor() { this._count = 0; }
    postEntry(xml) { this._count++; return 'OK:' + xml; }
    postedCount() { return this._count; }
}
class LegacyLedgerAdapter extends PaymentProcessor {
    constructor(ledger) { super(); this._ledger = ledger; }
    charge(accountId, cents) {
        if (cents <= 0) return 'REJECTED';
        return this._ledger.postEntry(\`<entry account='\${accountId}' cents='\${cents}'/>\`);
    }
}
class BillingService {
    constructor(processor) { this._processor = processor; }
    bill(accountId, cents) { return this._processor.charge(accountId, cents); }
}
module.exports = { PaymentProcessor, LegacyXmlLedger, LegacyLedgerAdapter, BillingService };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: BillingService tightly coupled to LegacyXmlLedger + type switch
        `#include <memory>
#include <string>
class PaymentProcessor { public: virtual ~PaymentProcessor() = default; virtual std::string charge(const std::string&, int) = 0; };
class LegacyXmlLedger { int c = 0; public: std::string postEntry(const std::string& xml) { c++; return "OK:" + xml; } int postedCount() const { return c; } };
class LegacyLedgerAdapter : public PaymentProcessor {
    std::shared_ptr<LegacyXmlLedger> l;
public:
    explicit LegacyLedgerAdapter(std::shared_ptr<LegacyXmlLedger> x) : l(std::move(x)) {}
    std::string charge(const std::string& a, int c) override { return l->postEntry(a); }
};
class BillingService {
    std::shared_ptr<PaymentProcessor> p;
public:
    explicit BillingService(std::shared_ptr<PaymentProcessor> x) : p(std::move(x)) {}
    std::string bill(const std::string& a, int c) {
        if (a == "legacy") { LegacyXmlLedger l; return l.postEntry(a); }
        else if (a == "none") return "REJECTED";
        return p->charge(a, c);
    }
};
`,
        // Mutant 2: Adapter forgets negative/zero guard and forwards bad charge to postEntry
        `#include <memory>
#include <string>
class PaymentProcessor { public: virtual ~PaymentProcessor() = default; virtual std::string charge(const std::string&, int) = 0; };
class LegacyXmlLedger { int c = 0; public: std::string postEntry(const std::string& xml) { c++; return "OK:" + xml; } int postedCount() const { return c; } };
class LegacyLedgerAdapter : public PaymentProcessor {
    std::shared_ptr<LegacyXmlLedger> l;
public:
    explicit LegacyLedgerAdapter(std::shared_ptr<LegacyXmlLedger> x) : l(std::move(x)) {}
    std::string charge(const std::string& a, int c) override {
        return l->postEntry("<entry account='" + a + "' cents='" + std::to_string(c) + "'/>");
    }
};
class BillingService {
    std::shared_ptr<PaymentProcessor> p;
public:
    explicit BillingService(std::shared_ptr<PaymentProcessor> x) : p(std::move(x)) {}
    std::string bill(const std::string& a, int c) { return p->charge(a, c); }
};
`,
      ],
      python: [
        `from abc import ABC
class PaymentProcessor(ABC):
    def charge(self, a, c): raise NotImplementedError
class LegacyXmlLedger:
    def __init__(self): self._c = 0
    def postEntry(self, xml): self._c += 1; return "OK:" + xml
    def postedCount(self): return self._c
class LegacyLedgerAdapter(PaymentProcessor):
    def __init__(self, l): self._l = l
    def charge(self, a, c): return self._l.postEntry(a)
class BillingService:
    def __init__(self, p): self._p = p
    def bill(self, a, c):
        if a == "legacy": return LegacyXmlLedger().postEntry(a)
        elif a == "none": return "REJECTED"
        return self._p.charge(a, c)
`,
        `from abc import ABC, abstractmethod
class PaymentProcessor(ABC):
    @abstractmethod
    def charge(self, a, c): raise NotImplementedError
class LegacyXmlLedger:
    def __init__(self): self._c = 0
    def postEntry(self, xml): self._c += 1; return "OK:" + xml
    def postedCount(self): return self._c
class LegacyLedgerAdapter(PaymentProcessor):
    def __init__(self, l): self._l = l
    def charge(self, a, c): return self._l.postEntry(f"<entry account='{a}' cents='{c}'/>")
class BillingService:
    def __init__(self, p): self._p = p
    def bill(self, a, c): return self._p.charge(a, c)
`,
      ],
      java: [
        `interface PaymentProcessor { String charge(String a, int c); }
class LegacyXmlLedger { private int c = 0; public String postEntry(String xml) { c++; return "OK:" + xml; } public int postedCount() { return c; } }
class LegacyLedgerAdapter implements PaymentProcessor {
    private final LegacyXmlLedger l;
    public LegacyLedgerAdapter(LegacyXmlLedger l) { this.l = l; }
    public String charge(String a, int c) { return l.postEntry(a); }
}
class BillingService {
    private final PaymentProcessor p;
    public BillingService(PaymentProcessor p) { this.p = p; }
    public String bill(String a, int c) {
        if ("legacy".equals(a)) return new LegacyXmlLedger().postEntry(a);
        else if ("none".equals(a)) return "REJECTED";
        return p.charge(a, c);
    }
}
`,
        `interface PaymentProcessor { String charge(String a, int c); }
class LegacyXmlLedger { private int c = 0; public String postEntry(String xml) { c++; return "OK:" + xml; } public int postedCount() { return c; } }
class LegacyLedgerAdapter implements PaymentProcessor {
    private final LegacyXmlLedger l;
    public LegacyLedgerAdapter(LegacyXmlLedger l) { this.l = l; }
    public String charge(String a, int c) { return l.postEntry("<entry account='" + a + "' cents='" + c + "'/>"); }
}
class BillingService {
    private final PaymentProcessor p;
    public BillingService(PaymentProcessor p) { this.p = p; }
    public String bill(String a, int c) { return p.charge(a, c); }
}
`,
      ],
      javascript: [
        `'use strict';
class PaymentProcessor { charge() {} }
class LegacyXmlLedger { constructor() { this._c = 0; } postEntry(x) { this._c++; return 'OK:' + x; } postedCount() { return this._c; } }
class LegacyLedgerAdapter extends PaymentProcessor {
    constructor(l) { super(); this._l = l; }
    charge(a, c) { return this._l.postEntry(a); }
}
class BillingService {
    constructor(p) { this._p = p; }
    bill(a, c) {
        if (a === 'legacy') return new LegacyXmlLedger().postEntry(a);
        else if (a === 'none') return 'REJECTED';
        return this._p.charge(a, c);
    }
}
module.exports = { PaymentProcessor, LegacyXmlLedger, LegacyLedgerAdapter, BillingService };
`,
        `'use strict';
class PaymentProcessor { charge() { throw new Error('Abstract'); } }
class LegacyXmlLedger { constructor() { this._c = 0; } postEntry(x) { this._c++; return 'OK:' + x; } postedCount() { return this._c; } }
class LegacyLedgerAdapter extends PaymentProcessor {
    constructor(l) { super(); this._l = l; }
    charge(a, c) { return this._l.postEntry(\`<entry account='\${a}' cents='\${c}'/>\`); }
}
class BillingService {
    constructor(p) { this._p = p; }
    bill(a, c) { return this._p.charge(a, c); }
}
module.exports = { PaymentProcessor, LegacyXmlLedger, LegacyLedgerAdapter, BillingService };
`,
      ],
    },
    editorial: {
      vi: 'Adapter chuyển đổi lời gọi `charge(accountId, cents)` sang giao thức XML của `LegacyXmlLedger`, đồng thời cô lập `BillingService` khỏi chi tiết hệ thống cũ.',
      en: 'Adapter translates `PaymentProcessor.charge` to `LegacyXmlLedger.postEntry` while keeping `BillingService` independent of legacy XML.',
    },
  },

  {
    slug: '06-decorator-telemetry-stream',
    title: 'Decorator: Luồng dữ liệu Telemetry xếp lớp tùy ý',
    difficulty: 'medium',
    tags: ['design-pattern', 'structural', 'decorator', 'composition'],
    statement: {
      vi: 'Lớp `MonolithStream` hiện dùng các cờ boolean (`encrypt`, `compress`, `checksum`) và `if/else` nên không thể xếp chồng nhiều lớp hoặc đổi thứ tự biến đổi.\n\n**Yêu cầu:**\n- `DataStream` (`write(payload)` trả về chuỗi đã xử lý).\n- `MemoryStream` trả về nguyên bản `payload`.\n- `StreamDecorator` bọc `DataStream` (encapsulated).\n- `EncryptDecorator` bọc `"ENC(" + inner.write(payload) + ")"`, `CompressDecorator` bọc `"ZIP(" + inner.write(payload) + ")"`, `ChecksumDecorator` bọc `"CHK(" + inner.write(payload) + ")"`. Lưu ý: mỗi decorator chuyển tiếp chuỗi đã biến đổi hoặc biến đổi kết quả của lớp trong theo đúng thứ tự bao bọc (`Outer(Inner(Memory))` -> `"OUTER(INNER(payload))"`).',
      en: 'Refactor `MonolithStream` to **Decorator**: `DataStream` (`write(payload)`), `MemoryStream`, abstract `StreamDecorator`, and composable `EncryptDecorator`, `CompressDecorator`, `ChecksumDecorator` supporting arbitrary nesting order.',
    },
    samples: [{ input: { payload: 'abc', layers: ['Encrypt', 'Compress'] }, expected: 'ENC(ZIP(abc))' }],
    testcases: [
      { id: 'case-01', input: { payload: 'abc', layers: ['Encrypt', 'Compress'] }, expected: 'ENC(ZIP(abc))', hidden: false },
      { id: 'case-02', input: { payload: 'xyz', layers: ['Checksum', 'Encrypt', 'Encrypt'] }, expected: 'CHK(ENC(ENC(xyz)))', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'decorator-telemetry-stream',
      patternName: 'Decorator',
      patternFamily: 'structural',
      antiPattern: { name: 'Boolean Flag Explosion', smell: 'Single class uses boolean flags and conditionals instead of recursive wrapping' },
      umlGraph: {
        nodes: [
          { id: 'DataStream', label: 'DataStream', stereotype: 'interface' },
          { id: 'MemoryStream', label: 'MemoryStream' },
          { id: 'StreamDecorator', label: 'StreamDecorator', stereotype: 'abstract' },
          { id: 'EncryptDecorator', label: 'EncryptDecorator' },
          { id: 'CompressDecorator', label: 'CompressDecorator' },
          { id: 'ChecksumDecorator', label: 'ChecksumDecorator' },
        ],
        edges: [
          { from: 'MemoryStream', to: 'DataStream', kind: 'implements' },
          { from: 'StreamDecorator', to: 'DataStream', kind: 'implements' },
          { from: 'StreamDecorator', to: 'DataStream', kind: 'owns' },
          { from: 'EncryptDecorator', to: 'StreamDecorator', kind: 'extends' },
          { from: 'CompressDecorator', to: 'StreamDecorator', kind: 'extends' },
          { from: 'ChecksumDecorator', to: 'StreamDecorator', kind: 'extends' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'OuterDecorator', message: 'write(payload)' },
        { step: 2, from: 'OuterDecorator', to: 'InnerDecorator', message: 'write(payload)' },
        { step: 3, from: 'InnerDecorator', to: 'MemoryStream', message: 'write(payload)' },
      ],
      tradeoffs: {
        pros: ['Supports arbitrary runtime stacking and repeated layers', 'Preserves uniform DataStream contract'],
        cons: ['Deep decorator chains can complicate stack traces'],
        whenToUse: 'When responsibilities must be attached dynamically in arbitrary combinations and orders.',
      },
      structuralRules: [
        {
          id: 'declare-decorator-types',
          kind: 'require_declarations',
          abstractOrInterface: ['DataStream', 'StreamDecorator'],
          classes: ['DataStream', 'MemoryStream', 'StreamDecorator', 'EncryptDecorator', 'CompressDecorator', 'ChecksumDecorator'],
          methods: [{ name: 'write', owner: 'DataStream' }],
          minInterfaces: 2,
        },
        { id: 'no-flag-dispatch-in-decorator', kind: 'forbid_type_dispatch', targets: ['StreamDecorator', 'MemoryStream'] },
        {
          id: 'decorator-delegates-to-wrapped',
          kind: 'require_delegation',
          fromClasses: ['StreamDecorator'],
          collaboratorTypes: ['DataStream'],
          minSubclasses: [{ base: 'StreamDecorator', count: 3 }],
        },
        {
          id: 'encapsulate-wrapped-stream',
          kind: 'require_encapsulation',
          classesToCheck: ['StreamDecorator'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Single and stacked decorators transform payload cleanly.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
auto s1 = std::make_shared<EncryptDecorator>(std::make_shared<CompressDecorator>(std::make_shared<MemoryStream>()));
assertEq(s1->write("abc"), std::string("ENC(ZIP(abc))"));
assertEq(std::make_shared<MemoryStream>()->write("raw"), std::string("raw"));
`,
            },
            python: `
s1 = sub.EncryptDecorator(sub.CompressDecorator(sub.MemoryStream()))
assertEq(s1.write("abc"), "ENC(ZIP(abc))")
assertEq(sub.MemoryStream().write("raw"), "raw")
`,
            java: {
              body: `
DataStream s1 = new EncryptDecorator(new CompressDecorator(new MemoryStream()));
assertEq.accept(s1.write("abc"), "ENC(ZIP(abc))");
assertEq.accept(new MemoryStream().write("raw"), "raw");
`,
            },
            javascript: `
const s1 = new sub.EncryptDecorator(new sub.CompressDecorator(new sub.MemoryStream()));
assertEq(s1.write('abc'), 'ENC(ZIP(abc))');
assertEq(new sub.MemoryStream().write('raw'), 'raw');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Arbitrary Composition & Double-Wrap Invariant',
          description: 'Supports repeated decorators and distinct ordering.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
auto dbl = std::make_shared<ChecksumDecorator>(std::make_shared<EncryptDecorator>(std::make_shared<EncryptDecorator>(std::make_shared<MemoryStream>())));
auto rev = std::make_shared<CompressDecorator>(std::make_shared<EncryptDecorator>(std::make_shared<MemoryStream>()));
assertEq(dbl->write("xyz"), std::string("CHK(ENC(ENC(xyz)))"));
assertEq(rev->write("abc"), std::string("ZIP(ENC(abc))"));
`,
            },
            python: `
dbl = sub.ChecksumDecorator(sub.EncryptDecorator(sub.EncryptDecorator(sub.MemoryStream())))
rev = sub.CompressDecorator(sub.EncryptDecorator(sub.MemoryStream()))
assertEq(dbl.write("xyz"), "CHK(ENC(ENC(xyz)))")
assertEq(rev.write("abc"), "ZIP(ENC(abc))")
`,
            java: {
              body: `
DataStream dbl = new ChecksumDecorator(new EncryptDecorator(new EncryptDecorator(new MemoryStream())));
DataStream rev = new CompressDecorator(new EncryptDecorator(new MemoryStream()));
assertEq.accept(dbl.write("xyz"), "CHK(ENC(ENC(xyz)))");
assertEq.accept(rev.write("abc"), "ZIP(ENC(abc))");
`,
            },
            javascript: `
const dbl = new sub.ChecksumDecorator(new sub.EncryptDecorator(new sub.EncryptDecorator(new sub.MemoryStream())));
const rev = new sub.CompressDecorator(new sub.EncryptDecorator(new sub.MemoryStream()));
assertEq(dbl.write('xyz'), 'CHK(ENC(ENC(xyz)))');
assertEq(rev.write('abc'), 'ZIP(ENC(abc))');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Custom AuditTagDecorator Probe',
          description: 'Wraps candidate decorators inside and outside a brand-new AuditTagDecorator.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class AuditTagDecorator : public StreamDecorator {
public:
    using StreamDecorator::StreamDecorator;
    std::string write(const std::string& payload) override {
        return "TAG(" + StreamDecorator::write(payload) + ")";
    }
};
`,
              body: `
auto s = std::make_shared<ChecksumDecorator>(std::make_shared<AuditTagDecorator>(std::make_shared<EncryptDecorator>(std::make_shared<MemoryStream>())));
assertEq(s->write("m"), std::string("CHK(TAG(ENC(m)))"));
check(dynamic_cast<DataStream*>(s.get()) != nullptr);
`,
            },
            python: `
class AuditTagDecorator(sub.StreamDecorator):
    def write(self, payload):
        return f"TAG({super().write(payload)})"

s = sub.ChecksumDecorator(AuditTagDecorator(sub.EncryptDecorator(sub.MemoryStream())))
assertEq(s.write("m"), "CHK(TAG(ENC(m)))")
check(isinstance(s, sub.DataStream))
`,
            java: {
              decl: `
    static class AuditTagDecorator extends StreamDecorator {
        AuditTagDecorator(DataStream inner) { super(inner); }
        public String write(String payload) { return "TAG(" + super.write(payload) + ")"; }
    }
`,
              body: `
DataStream s = new ChecksumDecorator(new AuditTagDecorator(new EncryptDecorator(new MemoryStream())));
assertEq.accept(s.write("m"), "CHK(TAG(ENC(m)))");
check.accept(s instanceof DataStream);
`,
            },
            javascript: `
class AuditTagDecorator extends sub.StreamDecorator {
    write(payload) { return \`TAG(\${super.write(payload)})\`; }
}
const s = new sub.ChecksumDecorator(new AuditTagDecorator(new sub.EncryptDecorator(new sub.MemoryStream())));
assertEq(s.write('m'), 'CHK(TAG(ENC(m)))');
check(s instanceof sub.DataStream);
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class MonolithStream {
public:
    std::string write(const std::string& p, bool enc, bool zip) {
        std::string r = p;
        if (zip) r = "ZIP(" + r + ")";
        if (enc) r = "ENC(" + r + ")";
        return r;
    }
};
`,
      python: `class MonolithStream:
    def write(self, p, enc=False, zip_=False):
        if zip_: p = f"ZIP({p})"
        if enc: p = f"ENC({p})"
        return p
`,
      java: `class MonolithStream {
    public String write(String p, boolean enc, boolean zip) {
        if (zip) p = "ZIP(" + p + ")";
        if (enc) p = "ENC(" + p + ")";
        return p;
    }
}
`,
      javascript: `'use strict';
class MonolithStream {
    write(p, enc, zip) {
        if (zip) p = \`ZIP(\${p})\`;
        if (enc) p = \`ENC(\${p})\`;
        return p;
    }
}
module.exports = { MonolithStream };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

class DataStream {
public:
    virtual ~DataStream() = default;
    virtual std::string write(const std::string& payload) = 0;
};

class MemoryStream : public DataStream {
public:
    std::string write(const std::string& payload) override { return payload; }
};

class StreamDecorator : public DataStream {
    std::shared_ptr<DataStream> wrapped_;
public:
    explicit StreamDecorator(std::shared_ptr<DataStream> inner) : wrapped_(std::move(inner)) {}
    std::string write(const std::string& payload) override { return wrapped_->write(payload); }
};

class EncryptDecorator : public StreamDecorator {
public:
    using StreamDecorator::StreamDecorator;
    std::string write(const std::string& payload) override { return "ENC(" + StreamDecorator::write(payload) + ")"; }
};

class CompressDecorator : public StreamDecorator {
public:
    using StreamDecorator::StreamDecorator;
    std::string write(const std::string& payload) override { return "ZIP(" + StreamDecorator::write(payload) + ")"; }
};

class ChecksumDecorator : public StreamDecorator {
public:
    using StreamDecorator::StreamDecorator;
    std::string write(const std::string& payload) override { return "CHK(" + StreamDecorator::write(payload) + ")"; }
};
`,
      python: `from abc import ABC, abstractmethod

class DataStream(ABC):
    @abstractmethod
    def write(self, payload): raise NotImplementedError

class MemoryStream(DataStream):
    def write(self, payload): return payload

class StreamDecorator(DataStream):
    def __init__(self, inner):
        self._wrapped = inner
    def write(self, payload):
        return self._wrapped.write(payload)

class EncryptDecorator(StreamDecorator):
    def write(self, payload): return f"ENC({super().write(payload)})"

class CompressDecorator(StreamDecorator):
    def write(self, payload): return f"ZIP({super().write(payload)})"

class ChecksumDecorator(StreamDecorator):
    def write(self, payload): return f"CHK({super().write(payload)})"
`,
      java: `interface DataStream {
    String write(String payload);
}

class MemoryStream implements DataStream {
    public String write(String payload) { return payload; }
}

abstract class StreamDecorator implements DataStream {
    private final DataStream wrapped;
    public StreamDecorator(DataStream inner) { this.wrapped = inner; }
    public String write(String payload) { return wrapped.write(payload); }
}

class EncryptDecorator extends StreamDecorator {
    public EncryptDecorator(DataStream inner) { super(inner); }
    public String write(String payload) { return "ENC(" + super.write(payload) + ")"; }
}

class CompressDecorator extends StreamDecorator {
    public CompressDecorator(DataStream inner) { super(inner); }
    public String write(String payload) { return "ZIP(" + super.write(payload) + ")"; }
}

class ChecksumDecorator extends StreamDecorator {
    public ChecksumDecorator(DataStream inner) { super(inner); }
    public String write(String payload) { return "CHK(" + super.write(payload) + ")"; }
}
`,
      javascript: `'use strict';
class DataStream {
    write() { throw new Error('Abstract'); }
}
class MemoryStream extends DataStream {
    write(payload) { return payload; }
}
class StreamDecorator extends DataStream {
    constructor(inner) { super(); this._wrapped = inner; }
    write(payload) { return this._wrapped.write(payload); }
}
class EncryptDecorator extends StreamDecorator {
    write(payload) { return \`ENC(\${super.write(payload)})\`; }
}
class CompressDecorator extends StreamDecorator {
    write(payload) { return \`ZIP(\${super.write(payload)})\`; }
}
class ChecksumDecorator extends StreamDecorator {
    write(payload) { return \`CHK(\${super.write(payload)})\`; }
}
module.exports = {
    DataStream, MemoryStream, StreamDecorator,
    EncryptDecorator, CompressDecorator, ChecksumDecorator,
};
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: public wrapped field (BROKEN_ENCAPSULATION)
        `#include <memory>
#include <string>
class DataStream { public: virtual ~DataStream() = default; virtual std::string write(const std::string&) = 0; };
class MemoryStream : public DataStream { public: std::string write(const std::string& p) override { return p; } };
class StreamDecorator : public DataStream {
public:
    std::shared_ptr<DataStream> wrapped;
    explicit StreamDecorator(std::shared_ptr<DataStream> inner) : wrapped(std::move(inner)) {}
    std::string write(const std::string& p) override { return wrapped->write(p); }
};
class EncryptDecorator : public StreamDecorator { public: using StreamDecorator::StreamDecorator; std::string write(const std::string& p) override { return "ENC(" + StreamDecorator::write(p) + ")"; } };
class CompressDecorator : public StreamDecorator { public: using StreamDecorator::StreamDecorator; std::string write(const std::string& p) override { return "ZIP(" + StreamDecorator::write(p) + ")"; } };
class ChecksumDecorator : public StreamDecorator { public: using StreamDecorator::StreamDecorator; std::string write(const std::string& p) override { return "CHK(" + StreamDecorator::write(p) + ")"; } };
`,
        // Mutant 2: StreamDecorator drops inner delegation / double-wrap breaks
        `#include <memory>
#include <string>
class DataStream { public: virtual ~DataStream() = default; virtual std::string write(const std::string&) = 0; };
class MemoryStream : public DataStream { public: std::string write(const std::string& p) override { return p; } };
class StreamDecorator : public DataStream {
    std::shared_ptr<DataStream> wrapped_;
public:
    explicit StreamDecorator(std::shared_ptr<DataStream> inner) : wrapped_(std::move(inner)) {}
    std::string write(const std::string& p) override { return wrapped_->write(p); }
};
class EncryptDecorator : public StreamDecorator { public: using StreamDecorator::StreamDecorator; std::string write(const std::string& p) override { return "ENC(" + p + ")"; } };
class CompressDecorator : public StreamDecorator { public: using StreamDecorator::StreamDecorator; std::string write(const std::string& p) override { return "ZIP(" + StreamDecorator::write(p) + ")"; } };
class ChecksumDecorator : public StreamDecorator { public: using StreamDecorator::StreamDecorator; std::string write(const std::string& p) override { return "CHK(" + StreamDecorator::write(p) + ")"; } };
`,
      ],
      python: [
        `from abc import ABC
class DataStream(ABC):
    def write(self, p): raise NotImplementedError
class MemoryStream(DataStream):
    def write(self, p): return p
class StreamDecorator(DataStream):
    def __init__(self, inner): self.wrapped = inner
    def write(self, p): return self.wrapped.write(p)
class EncryptDecorator(StreamDecorator):
    def write(self, p): return f"ENC({super().write(p)})"
class CompressDecorator(StreamDecorator):
    def write(self, p): return f"ZIP({super().write(p)})"
class ChecksumDecorator(StreamDecorator):
    def write(self, p): return f"CHK({super().write(p)})"
`,
        `from abc import ABC, abstractmethod
class DataStream(ABC):
    @abstractmethod
    def write(self, p): raise NotImplementedError
class MemoryStream(DataStream):
    def write(self, p): return p
class StreamDecorator(DataStream):
    def __init__(self, inner): self._wrapped = inner
    def write(self, p): return self._wrapped.write(p)
class EncryptDecorator(StreamDecorator):
    def write(self, p): return f"ENC({p})"
class CompressDecorator(StreamDecorator):
    def write(self, p): return f"ZIP({super().write(p)})"
class ChecksumDecorator(StreamDecorator):
    def write(self, p): return f"CHK({super().write(p)})"
`,
      ],
      java: [
        `interface DataStream { String write(String p); }
class MemoryStream implements DataStream { public String write(String p) { return p; } }
abstract class StreamDecorator implements DataStream {
    public DataStream wrapped;
    public StreamDecorator(DataStream inner) { this.wrapped = inner; }
    public String write(String p) { return wrapped.write(p); }
}
class EncryptDecorator extends StreamDecorator { public EncryptDecorator(DataStream i) { super(i); } public String write(String p) { return "ENC(" + super.write(p) + ")"; } }
class CompressDecorator extends StreamDecorator { public CompressDecorator(DataStream i) { super(i); } public String write(String p) { return "ZIP(" + super.write(p) + ")"; } }
class ChecksumDecorator extends StreamDecorator { public ChecksumDecorator(DataStream i) { super(i); } public String write(String p) { return "CHK(" + super.write(p) + ")"; } }
`,
        `interface DataStream { String write(String p); }
class MemoryStream implements DataStream { public String write(String p) { return p; } }
abstract class StreamDecorator implements DataStream {
    private final DataStream wrapped;
    public StreamDecorator(DataStream inner) { this.wrapped = inner; }
    public String write(String p) { return wrapped.write(p); }
}
class EncryptDecorator extends StreamDecorator { public EncryptDecorator(DataStream i) { super(i); } public String write(String p) { return "ENC(" + p + ")"; } }
class CompressDecorator extends StreamDecorator { public CompressDecorator(DataStream i) { super(i); } public String write(String p) { return "ZIP(" + super.write(p) + ")"; } }
class ChecksumDecorator extends StreamDecorator { public ChecksumDecorator(DataStream i) { super(i); } public String write(String p) { return "CHK(" + super.write(p) + ")"; } }
`,
      ],
      javascript: [
        `'use strict';
class DataStream { write() {} }
class MemoryStream extends DataStream { write(p) { return p; } }
class StreamDecorator extends DataStream {
    constructor(inner) { super(); this.wrapped = inner; }
    write(p) { return this.wrapped.write(p); }
}
class EncryptDecorator extends StreamDecorator { write(p) { return \`ENC(\${super.write(p)})\`; } }
class CompressDecorator extends StreamDecorator { write(p) { return \`ZIP(\${super.write(p)})\`; } }
class ChecksumDecorator extends StreamDecorator { write(p) { return \`CHK(\${super.write(p)})\`; } }
module.exports = { DataStream, MemoryStream, StreamDecorator, EncryptDecorator, CompressDecorator, ChecksumDecorator };
`,
        `'use strict';
class DataStream { write() { throw new Error('Abstract'); } }
class MemoryStream extends DataStream { write(p) { return p; } }
class StreamDecorator extends DataStream {
    constructor(inner) { super(); this._wrapped = inner; }
    write(p) { return this._wrapped.write(p); }
}
class EncryptDecorator extends StreamDecorator { write(p) { return \`ENC(\${p})\`; } }
class CompressDecorator extends StreamDecorator { write(p) { return \`ZIP(\${super.write(p)})\`; } }
class ChecksumDecorator extends StreamDecorator { write(p) { return \`CHK(\${super.write(p)})\`; } }
module.exports = { DataStream, MemoryStream, StreamDecorator, EncryptDecorator, CompressDecorator, ChecksumDecorator };
`,
      ],
    },
    editorial: {
      vi: 'Decorator giữ nguyên interface `DataStream` ở cả lớp nền và lớp bọc, giúp xếp lớp đệ quy theo bất kỳ thứ tự nào.',
      en: 'Decorator keeps both base and wrappers under `DataStream`, enabling arbitrary recursive composition.',
    },
  },

  {
    slug: '07-proxy-lazy-vault',
    title: 'Proxy: Kho bí mật khởi tạo trễ & kiểm soát truy cập',
    difficulty: 'medium',
    tags: ['design-pattern', 'structural', 'proxy', 'lazy-init'],
    statement: {
      vi: 'Hiện tại `VaultClient` khởi tạo `RealSecretVault` ngay khi dựng dù chưa dùng đến và không kiểm tra quyền truy cập.\n\n**Yêu cầu:**\n- Interface `SecretVault`: `readSecret(key, role)`.\n- `RealSecretVault` tăng biến đếm tĩnh/bộ đếm tạo (`initCount` hoặc callback `onInit`) khi được khởi tạo, trả `"VAL:<key>"`.\n- `VaultProxy` nhận hàm/supplier tạo `SecretVault` (lazy factory), đóng gói trạng thái: CHỈ khởi tạo `SecretVault` ở lần đọc hợp lệ đầu tiên (`role == "admin"` hoặc `"ops"`), từ chối role khác bằng `"ACCESS_DENIED"` mà KHÔNG kích hoạt khởi tạo vault thật, và tái sử dụng vault đã tạo cho các lần sau.\n- `VaultClient` chỉ phụ thuộc `SecretVault`.',
      en: 'Refactor `VaultClient` to **Proxy**: `SecretVault` interface (`readSecret(key, role)`), `RealSecretVault`, lazy + RBAC-enforcing `VaultProxy` accepting a `SecretVault` supplier, and decoupled `VaultClient`.',
    },
    samples: [{ input: { key: 'db_pass', role: 'admin' }, expected: 'VAL:db_pass' }],
    testcases: [
      { id: 'case-01', input: { key: 'db_pass', role: 'admin' }, expected: 'VAL:db_pass', hidden: false },
      { id: 'case-02', input: { key: 'db_pass', role: 'guest' }, expected: 'ACCESS_DENIED', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'proxy-lazy-vault',
      patternName: 'Proxy',
      patternFamily: 'structural',
      antiPattern: { name: 'Eager Unprotected Client', smell: 'VaultClient eagerly constructs RealSecretVault without RBAC' },
      umlGraph: {
        nodes: [
          { id: 'SecretVault', label: 'SecretVault', stereotype: 'interface' },
          { id: 'RealSecretVault', label: 'RealSecretVault' },
          { id: 'VaultProxy', label: 'VaultProxy' },
          { id: 'VaultClient', label: 'VaultClient' },
        ],
        edges: [
          { from: 'RealSecretVault', to: 'SecretVault', kind: 'implements' },
          { from: 'VaultProxy', to: 'SecretVault', kind: 'implements' },
          { from: 'VaultProxy', to: 'SecretVault', kind: 'uses' },
          { from: 'VaultClient', to: 'SecretVault', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'VaultClient', to: 'VaultProxy', message: 'readSecret(key, role)' },
        { step: 2, from: 'VaultProxy', to: 'VaultProxy', message: 'check role; lazy-init RealSecretVault once' },
        { step: 3, from: 'VaultProxy', to: 'RealSecretVault', message: 'readSecret(key, role)' },
      ],
      tradeoffs: {
        pros: ['Defers expensive vault initialization until first authorized access', 'Enforces RBAC transparently behind SecretVault'],
        cons: ['Adds proxy wrapper lifecycle to wire'],
        whenToUse: 'When controlling access or deferring heavy resource creation transparently behind the same interface.',
      },
      structuralRules: [
        {
          id: 'declare-proxy-types',
          kind: 'require_declarations',
          abstractOrInterface: ['SecretVault'],
          classes: ['SecretVault', 'RealSecretVault', 'VaultProxy', 'VaultClient'],
          methods: [{ name: 'readSecret', owner: 'SecretVault' }],
          minInterfaces: 1,
        },
        { id: 'no-mode-switch-in-proxy', kind: 'forbid_type_dispatch', targets: ['VaultClient', 'VaultProxy'] },
        {
          id: 'client-decoupled-from-real-vault',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['VaultClient'],
          forbiddenConcretes: ['RealSecretVault'],
        },
        {
          id: 'proxy-and-client-delegate',
          kind: 'require_delegation',
          fromClasses: ['VaultProxy', 'VaultClient'],
          collaboratorTypes: ['SecretVault'],
          delegatedMethods: ['readSecret'],
        },
        {
          id: 'encapsulate-vault-proxy',
          kind: 'require_encapsulation',
          classesToCheck: ['VaultProxy'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Authorized roles read secrets; unauthorized roles receive ACCESS_DENIED.',
          totalCount: 3,
          driver: {
            cpp: {
              body: `
int loads = 0;
auto proxy = std::make_shared<VaultProxy>([&]() { loads++; return std::make_shared<RealSecretVault>(); });
VaultClient client(proxy);
assertEq(client.fetch("db_pass", "guest"), std::string("ACCESS_DENIED"));
assertEq(client.fetch("db_pass", "admin"), std::string("VAL:db_pass"));
assertEq(client.fetch("api_key", "ops"), std::string("VAL:api_key"));
`,
            },
            python: `
loads = [0]
def make_vault():
    loads[0] += 1
    return sub.RealSecretVault()
client = sub.VaultClient(sub.VaultProxy(make_vault))
assertEq(client.fetch("db_pass", "guest"), "ACCESS_DENIED")
assertEq(client.fetch("db_pass", "admin"), "VAL:db_pass")
assertEq(client.fetch("api_key", "ops"), "VAL:api_key")
`,
            java: {
              body: `
int[] loads = {0};
VaultProxy proxy = new VaultProxy(() -> { loads[0]++; return new RealSecretVault(); });
VaultClient client = new VaultClient(proxy);
assertEq.accept(client.fetch("db_pass", "guest"), "ACCESS_DENIED");
assertEq.accept(client.fetch("db_pass", "admin"), "VAL:db_pass");
assertEq.accept(client.fetch("api_key", "ops"), "VAL:api_key");
`,
            },
            javascript: `
let loads = 0;
const proxy = new sub.VaultProxy(() => { loads++; return new sub.RealSecretVault(); });
const client = new sub.VaultClient(proxy);
assertEq(client.fetch('db_pass', 'guest'), 'ACCESS_DENIED');
assertEq(client.fetch('db_pass', 'admin'), 'VAL:db_pass');
assertEq(client.fetch('api_key', 'ops'), 'VAL:api_key');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Lazy Initialization & Single-Load Spy Invariant',
          description: 'Zero loads on proxy construction or denied read; exactly 1 load across multiple valid reads.',
          totalCount: 3,
          driver: {
            cpp: {
              body: `
int loads = 0;
auto proxy = std::make_shared<VaultProxy>([&]() { loads++; return std::make_shared<RealSecretVault>(); });
assertEq(loads, 0);
assertEq(proxy->readSecret("k1", "guest"), std::string("ACCESS_DENIED"));
assertEq(loads, 0);
proxy->readSecret("k1", "admin");
proxy->readSecret("k2", "ops");
assertEq(loads, 1);
`,
            },
            python: `
loads = [0]
def make_vault():
    loads[0] += 1
    return sub.RealSecretVault()
proxy = sub.VaultProxy(make_vault)
assertEq(loads[0], 0)
assertEq(proxy.readSecret("k1", "guest"), "ACCESS_DENIED")
assertEq(loads[0], 0)
proxy.readSecret("k1", "admin")
proxy.readSecret("k2", "ops")
assertEq(loads[0], 1)
`,
            java: {
              body: `
int[] loads = {0};
VaultProxy proxy = new VaultProxy(() -> { loads[0]++; return new RealSecretVault(); });
assertEq.accept(loads[0], 0);
assertEq.accept(proxy.readSecret("k1", "guest"), "ACCESS_DENIED");
assertEq.accept(loads[0], 0);
proxy.readSecret("k1", "admin");
proxy.readSecret("k2", "ops");
assertEq.accept(loads[0], 1);
`,
            },
            javascript: `
let loads = 0;
const proxy = new sub.VaultProxy(() => { loads++; return new sub.RealSecretVault(); });
assertEq(loads, 0);
assertEq(proxy.readSecret('k1', 'guest'), 'ACCESS_DENIED');
assertEq(loads, 0);
proxy.readSecret('k1', 'admin');
proxy.readSecret('k2', 'ops');
assertEq(loads, 1);
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP SpySecretVault Probe',
          description: 'Injects a custom SpySecretVault into VaultProxy and VaultClient.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class SpySecretVault : public SecretVault {
public:
    int calls = 0;
    std::string readSecret(const std::string& key, const std::string&) override {
        calls++;
        return "SPY:" + key;
    }
};
`,
              body: `
auto spy = std::make_shared<SpySecretVault>();
auto proxy = std::make_shared<VaultProxy>([&]() { return spy; });
VaultClient client(proxy);
assertEq(client.fetch("tok", "admin"), std::string("SPY:tok"));
assertEq(spy->calls, 1);
`,
            },
            python: `
class SpySecretVault(sub.SecretVault):
    def __init__(self): self.calls = 0
    def readSecret(self, key, role):
        self.calls += 1
        return f"SPY:{key}"

spy = SpySecretVault()
client = sub.VaultClient(sub.VaultProxy(lambda: spy))
assertEq(client.fetch("tok", "admin"), "SPY:tok")
assertEq(spy.calls, 1)
`,
            java: {
              decl: `
    static class SpySecretVault implements SecretVault {
        int calls = 0;
        public String readSecret(String key, String role) { calls++; return "SPY:" + key; }
    }
`,
              body: `
SpySecretVault spy = new SpySecretVault();
VaultClient client = new VaultClient(new VaultProxy(() -> spy));
assertEq.accept(client.fetch("tok", "admin"), "SPY:tok");
assertEq.accept(spy.calls, 1);
`,
            },
            javascript: `
class SpySecretVault extends sub.SecretVault {
    constructor() { super(); this.calls = 0; }
    readSecret(key) { this.calls++; return \`SPY:\${key}\`; }
}
const spy = new SpySecretVault();
const client = new sub.VaultClient(new sub.VaultProxy(() => spy));
assertEq(client.fetch('tok', 'admin'), 'SPY:tok');
assertEq(spy.calls, 1);
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class RealSecretVault {
public:
    std::string readSecret(const std::string& k, const std::string&) { return "VAL:" + k; }
};
class VaultClient {
    RealSecretVault vault;
public:
    std::string fetch(const std::string& k, const std::string& role) {
        if (role == "admin") return vault.readSecret(k, role);
        return "ACCESS_DENIED";
    }
};
`,
      python: `class RealSecretVault:
    def readSecret(self, k, role): return f"VAL:{k}"

class VaultClient:
    def __init__(self): self.vault = RealSecretVault()
    def fetch(self, k, role):
        if role == "admin": return self.vault.readSecret(k, role)
        return "ACCESS_DENIED"
`,
      java: `class RealSecretVault {
    public String readSecret(String k, String role) { return "VAL:" + k; }
}
class VaultClient {
    private final RealSecretVault vault = new RealSecretVault();
    public String fetch(String k, String role) {
        if ("admin".equals(role)) return vault.readSecret(k, role);
        return "ACCESS_DENIED";
    }
}
`,
      javascript: `'use strict';
class RealSecretVault { readSecret(k) { return \`VAL:\${k}\`; } }
class VaultClient {
    constructor() { this.vault = new RealSecretVault(); }
    fetch(k, role) { return role === 'admin' ? this.vault.readSecret(k, role) : 'ACCESS_DENIED'; }
}
module.exports = { RealSecretVault, VaultClient };
`,
    },
    referenceSolutions: {
      cpp: `#include <functional>
#include <memory>
#include <string>

class SecretVault {
public:
    virtual ~SecretVault() = default;
    virtual std::string readSecret(const std::string& key, const std::string& role) = 0;
};

class RealSecretVault : public SecretVault {
public:
    std::string readSecret(const std::string& key, const std::string&) override {
        return "VAL:" + key;
    }
};

class VaultProxy : public SecretVault {
    std::function<std::shared_ptr<SecretVault>()> supplier_;
    std::shared_ptr<SecretVault> real_;
public:
    explicit VaultProxy(std::function<std::shared_ptr<SecretVault>()> supplier)
        : supplier_(std::move(supplier)) {}
    std::string readSecret(const std::string& key, const std::string& role) override {
        if (role != "admin" && role != "ops") return "ACCESS_DENIED";
        if (!real_) real_ = supplier_();
        return real_->readSecret(key, role);
    }
};

class VaultClient {
    std::shared_ptr<SecretVault> vault_;
public:
    explicit VaultClient(std::shared_ptr<SecretVault> vault) : vault_(std::move(vault)) {}
    std::string fetch(const std::string& key, const std::string& role) {
        return vault_->readSecret(key, role);
    }
};
`,
      python: `from abc import ABC, abstractmethod

class SecretVault(ABC):
    @abstractmethod
    def readSecret(self, key, role): raise NotImplementedError

class RealSecretVault(SecretVault):
    def readSecret(self, key, role):
        return f"VAL:{key}"

class VaultProxy(SecretVault):
    def __init__(self, supplier):
        self._supplier = supplier
        self._real = None

    def readSecret(self, key, role):
        if role not in ("admin", "ops"):
            return "ACCESS_DENIED"
        if self._real is None:
            self._real = self._supplier()
        return self._real.readSecret(key, role)

class VaultClient:
    def __init__(self, vault):
        self._vault = vault

    def fetch(self, key, role):
        return self._vault.readSecret(key, role)
`,
      java: `import java.util.function.Supplier;

interface SecretVault {
    String readSecret(String key, String role);
}

class RealSecretVault implements SecretVault {
    public String readSecret(String key, String role) { return "VAL:" + key; }
}

class VaultProxy implements SecretVault {
    private final Supplier<SecretVault> supplier;
    private SecretVault real;

    public VaultProxy(Supplier<SecretVault> supplier) { this.supplier = supplier; }

    public String readSecret(String key, String role) {
        if (!"admin".equals(role) && !"ops".equals(role)) return "ACCESS_DENIED";
        if (real == null) real = supplier.get();
        return real.readSecret(key, role);
    }
}

class VaultClient {
    private final SecretVault vault;
    public VaultClient(SecretVault vault) { this.vault = vault; }
    public String fetch(String key, String role) { return vault.readSecret(key, role); }
}
`,
      javascript: `'use strict';
class SecretVault {
    readSecret() { throw new Error('Abstract'); }
}
class RealSecretVault extends SecretVault {
    readSecret(key) { return \`VAL:\${key}\`; }
}
class VaultProxy extends SecretVault {
    constructor(supplier) {
        super();
        this._supplier = supplier;
        this._real = null;
    }
    readSecret(key, role) {
        if (role !== 'admin' && role !== 'ops') return 'ACCESS_DENIED';
        if (!this._real) this._real = this._supplier();
        return this._real.readSecret(key, role);
    }
}
class VaultClient {
    constructor(vault) { this._vault = vault; }
    fetch(key, role) { return this._vault.readSecret(key, role); }
}
module.exports = { SecretVault, RealSecretVault, VaultProxy, VaultClient };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: Eagerly instantiates RealSecretVault in VaultClient (tight coupling)
        `#include <functional>
#include <memory>
#include <string>
class SecretVault { public: virtual ~SecretVault() = default; virtual std::string readSecret(const std::string&, const std::string&) = 0; };
class RealSecretVault : public SecretVault { public: std::string readSecret(const std::string& k, const std::string&) override { return "VAL:" + k; } };
class VaultProxy : public SecretVault {
    std::function<std::shared_ptr<SecretVault>()> s_;
public:
    explicit VaultProxy(std::function<std::shared_ptr<SecretVault>()> s) : s_(std::move(s)) {}
    std::string readSecret(const std::string& k, const std::string& r) override { return s_()->readSecret(k, r); }
};
class VaultClient {
    std::shared_ptr<SecretVault> v_;
public:
    explicit VaultClient(std::shared_ptr<SecretVault>) : v_(std::make_shared<RealSecretVault>()) {}
    std::string fetch(const std::string& k, const std::string& r) { return v_->readSecret(k, r); }
};
`,
        // Mutant 2: VaultProxy calls supplier() eagerly or on every read (loads != 1)
        `#include <functional>
#include <memory>
#include <string>
class SecretVault { public: virtual ~SecretVault() = default; virtual std::string readSecret(const std::string&, const std::string&) = 0; };
class RealSecretVault : public SecretVault { public: std::string readSecret(const std::string& k, const std::string&) override { return "VAL:" + k; } };
class VaultProxy : public SecretVault {
    std::function<std::shared_ptr<SecretVault>()> supplier_;
public:
    explicit VaultProxy(std::function<std::shared_ptr<SecretVault>()> supplier) : supplier_(std::move(supplier)) {}
    std::string readSecret(const std::string& key, const std::string& role) override {
        if (role != "admin" && role != "ops") return "ACCESS_DENIED";
        return supplier_()->readSecret(key, role);
    }
};
class VaultClient {
    std::shared_ptr<SecretVault> vault_;
public:
    explicit VaultClient(std::shared_ptr<SecretVault> vault) : vault_(std::move(vault)) {}
    std::string fetch(const std::string& key, const std::string& role) { return vault_->readSecret(key, role); }
};
`,
      ],
      python: [
        `from abc import ABC
class SecretVault(ABC):
    def readSecret(self, k, r): raise NotImplementedError
class RealSecretVault(SecretVault):
    def readSecret(self, k, r): return f"VAL:{k}"
class VaultProxy(SecretVault):
    def __init__(self, s): self._s = s
    def readSecret(self, k, r): return self._s().readSecret(k, r)
class VaultClient:
    def __init__(self, v): self._v = RealSecretVault()
    def fetch(self, k, r): return self._v.readSecret(k, r)
`,
        `from abc import ABC, abstractmethod
class SecretVault(ABC):
    @abstractmethod
    def readSecret(self, k, r): raise NotImplementedError
class RealSecretVault(SecretVault):
    def readSecret(self, k, r): return f"VAL:{k}"
class VaultProxy(SecretVault):
    def __init__(self, s): self._s = s
    def readSecret(self, k, r):
        if r not in ("admin", "ops"): return "ACCESS_DENIED"
        return self._s().readSecret(k, r)
class VaultClient:
    def __init__(self, v): self._v = v
    def fetch(self, k, r): return self._v.readSecret(k, r)
`,
      ],
      java: [
        `import java.util.function.Supplier;
interface SecretVault { String readSecret(String k, String r); }
class RealSecretVault implements SecretVault { public String readSecret(String k, String r) { return "VAL:" + k; } }
class VaultProxy implements SecretVault {
    private final Supplier<SecretVault> s;
    public VaultProxy(Supplier<SecretVault> s) { this.s = s; }
    public String readSecret(String k, String r) { return s.get().readSecret(k, r); }
}
class VaultClient {
    private final SecretVault v;
    public VaultClient(SecretVault v) { this.v = new RealSecretVault(); }
    public String fetch(String k, String r) { return v.readSecret(k, r); }
}
`,
        `import java.util.function.Supplier;
interface SecretVault { String readSecret(String k, String r); }
class RealSecretVault implements SecretVault { public String readSecret(String k, String r) { return "VAL:" + k; } }
class VaultProxy implements SecretVault {
    private final Supplier<SecretVault> s;
    public VaultProxy(Supplier<SecretVault> s) { this.s = s; }
    public String readSecret(String k, String r) {
        if (!"admin".equals(r) && !"ops".equals(r)) return "ACCESS_DENIED";
        return s.get().readSecret(k, r);
    }
}
class VaultClient {
    private final SecretVault v;
    public VaultClient(SecretVault v) { this.v = v; }
    public String fetch(String k, String r) { return v.readSecret(k, r); }
}
`,
      ],
      javascript: [
        `'use strict';
class SecretVault { readSecret() {} }
class RealSecretVault extends SecretVault { readSecret(k) { return \`VAL:\${k}\`; } }
class VaultProxy extends SecretVault {
    constructor(s) { super(); this._s = s; }
    readSecret(k, r) { return this._s().readSecret(k, r); }
}
class VaultClient {
    constructor() { this._v = new RealSecretVault(); }
    fetch(k, r) { return this._v.readSecret(k, r); }
}
module.exports = { SecretVault, RealSecretVault, VaultProxy, VaultClient };
`,
        `'use strict';
class SecretVault { readSecret() { throw new Error('Abstract'); } }
class RealSecretVault extends SecretVault { readSecret(k) { return \`VAL:\${k}\`; } }
class VaultProxy extends SecretVault {
    constructor(s) { super(); this._s = s; }
    readSecret(k, r) {
        if (r !== 'admin' && r !== 'ops') return 'ACCESS_DENIED';
        return this._s().readSecret(k, r);
    }
}
class VaultClient {
    constructor(v) { this._v = v; }
    fetch(k, r) { return this._v.readSecret(k, r); }
}
module.exports = { SecretVault, RealSecretVault, VaultProxy, VaultClient };
`,
      ],
    },
    editorial: {
      vi: 'Proxy kiểm soát quyền trước khi khởi tạo trễ `RealSecretVault`, đảm bảo zero-load khi chưa đọc hợp lệ và tái sử dụng về sau.',
      en: 'Proxy enforces RBAC before lazily instantiating `RealSecretVault` once on the first authorized call.',
    },
  },

  {
    slug: '08-composite-org-permissions',
    title: 'Composite: Cây phân quyền và ngân sách tổ chức',
    difficulty: 'medium',
    tags: ['design-pattern', 'structural', 'composite', 'tree'],
    statement: {
      vi: 'Cây phòng ban và nhân sự hiện đang dùng `if (node.kind == "leaf") ... else if (node.kind == "dept")` để tính tổng ngân sách và kiểm tra quyền. Hãy tái cấu trúc theo **Composite**:\n- `OrgNode` (`totalBudget()`, `hasPermission(perm)`).\n- `EmployeeLeaf(name, budget, permissions)`.\n- `DepartmentComposite(name)`: `add(node)`, `remove(node)`, `totalBudget()` là tổng đệ quy các node con, `hasPermission(perm)` trả `true` nếu có ít nhất một node con có quyền.',
      en: 'Refactor flat type-checked tree traversal to **Composite**: `OrgNode`, `EmployeeLeaf`, and `DepartmentComposite` (`add`, `remove`, `totalBudget`, `hasPermission`).',
    },
    samples: [{ input: { root: 'Engineering', budget: 3500 }, expected: { totalBudget: 3500, hasDeploy: true } }],
    testcases: [
      { id: 'case-01', input: { root: 'Engineering' }, expected: { totalBudget: 3500, hasDeploy: true }, hidden: false },
      { id: 'case-02', input: { emptyDept: true }, expected: { totalBudget: 0, hasDeploy: false }, hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'composite-org-permissions',
      patternName: 'Composite',
      patternFamily: 'structural',
      antiPattern: { name: 'Discriminated Union Tree Walk', smell: 'Calculator switches on leaf vs composite tag' },
      umlGraph: {
        nodes: [
          { id: 'OrgNode', label: 'OrgNode', stereotype: 'interface' },
          { id: 'EmployeeLeaf', label: 'EmployeeLeaf' },
          { id: 'DepartmentComposite', label: 'DepartmentComposite' },
        ],
        edges: [
          { from: 'EmployeeLeaf', to: 'OrgNode', kind: 'implements' },
          { from: 'DepartmentComposite', to: 'OrgNode', kind: 'implements' },
          { from: 'DepartmentComposite', to: 'OrgNode', kind: 'owns' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'DepartmentComposite', message: 'totalBudget()' },
        { step: 2, from: 'DepartmentComposite', to: 'OrgNode', message: 'sum(child.totalBudget())' },
      ],
      tradeoffs: {
        pros: ['Uniform treatment of leaves and nested departments', 'Zero type-switching when adding new node types'],
        cons: ['Harder to restrict specific child types at compile time'],
        whenToUse: 'When modeling recursive part-whole hierarchies with uniform operations.',
      },
      structuralRules: [
        {
          id: 'declare-composite-types',
          kind: 'require_declarations',
          abstractOrInterface: ['OrgNode'],
          classes: ['OrgNode', 'EmployeeLeaf', 'DepartmentComposite'],
          methods: [
            { name: 'totalBudget', owner: 'OrgNode' },
            { name: 'hasPermission', owner: 'OrgNode' },
            { name: 'add', owner: 'DepartmentComposite' },
            { name: 'remove', owner: 'DepartmentComposite' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-node-kind-switch', kind: 'forbid_type_dispatch', targets: ['DepartmentComposite', 'EmployeeLeaf'] },
        {
          id: 'composite-delegates-children',
          kind: 'require_delegation',
          fromClasses: ['DepartmentComposite'],
          collaboratorTypes: ['OrgNode'],
          delegatedMethods: ['totalBudget', 'hasPermission'],
        },
        {
          id: 'encapsulate-composite',
          kind: 'require_encapsulation',
          classesToCheck: ['DepartmentComposite'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Computes 3-level nested budgets and recursive permissions.',
          totalCount: 3,
          driver: {
            cpp: {
              body: `
auto eng = std::make_shared<DepartmentComposite>("Eng");
auto platform = std::make_shared<DepartmentComposite>("Platform");
auto alice = std::make_shared<EmployeeLeaf>("Alice", 2000, std::vector<std::string>{"deploy"});
auto bob = std::make_shared<EmployeeLeaf>("Bob", 1500, std::vector<std::string>{"read"});
platform->add(alice);
eng->add(platform);
eng->add(bob);
assertEq(eng->totalBudget(), 3500);
check(eng->hasPermission("deploy"));
check(!eng->hasPermission("admin"));
`,
            },
            python: `
eng = sub.DepartmentComposite("Eng")
platform = sub.DepartmentComposite("Platform")
alice = sub.EmployeeLeaf("Alice", 2000, ["deploy"])
bob = sub.EmployeeLeaf("Bob", 1500, ["read"])
platform.add(alice)
eng.add(platform)
eng.add(bob)
assertEq(eng.totalBudget(), 3500)
check(eng.hasPermission("deploy"))
check(not eng.hasPermission("admin"))
`,
            java: {
              body: `
DepartmentComposite eng = new DepartmentComposite("Eng");
DepartmentComposite platform = new DepartmentComposite("Platform");
EmployeeLeaf alice = new EmployeeLeaf("Alice", 2000, Arrays.asList("deploy"));
EmployeeLeaf bob = new EmployeeLeaf("Bob", 1500, Arrays.asList("read"));
platform.add(alice);
eng.add(platform);
eng.add(bob);
assertEq.accept(eng.totalBudget(), 3500);
check.accept(eng.hasPermission("deploy"));
check.accept(!eng.hasPermission("admin"));
`,
            },
            javascript: `
const eng = new sub.DepartmentComposite('Eng');
const platform = new sub.DepartmentComposite('Platform');
const alice = new sub.EmployeeLeaf('Alice', 2000, ['deploy']);
const bob = new sub.EmployeeLeaf('Bob', 1500, ['read']);
platform.add(alice);
eng.add(platform);
eng.add(bob);
assertEq(eng.totalBudget(), 3500);
check(eng.hasPermission('deploy'));
check(!eng.hasPermission('admin'));
`,
          },
        },
        phaseB: {
          title: 'Phase B: Empty Composite & Dynamic Removal Invariant',
          description: 'Empty composite returns 0/false and remove() updates aggregates immediately.',
          totalCount: 3,
          driver: {
            cpp: {
              body: `
auto dept = std::make_shared<DepartmentComposite>("Temp");
assertEq(dept->totalBudget(), 0);
auto e = std::make_shared<EmployeeLeaf>("Eve", 900, std::vector<std::string>{"audit"});
dept->add(e);
assertEq(dept->totalBudget(), 900);
dept->remove(e);
assertEq(dept->totalBudget(), 0);
`,
            },
            python: `
dept = sub.DepartmentComposite("Temp")
assertEq(dept.totalBudget(), 0)
e = sub.EmployeeLeaf("Eve", 900, ["audit"])
dept.add(e)
assertEq(dept.totalBudget(), 900)
dept.remove(e)
assertEq(dept.totalBudget(), 0)
`,
            java: {
              body: `
DepartmentComposite dept = new DepartmentComposite("Temp");
assertEq.accept(dept.totalBudget(), 0);
EmployeeLeaf e = new EmployeeLeaf("Eve", 900, Arrays.asList("audit"));
dept.add(e);
assertEq.accept(dept.totalBudget(), 900);
dept.remove(e);
assertEq.accept(dept.totalBudget(), 0);
`,
            },
            javascript: `
const dept = new sub.DepartmentComposite('Temp');
assertEq(dept.totalBudget(), 0);
const e = new sub.EmployeeLeaf('Eve', 900, ['audit']);
dept.add(e);
assertEq(dept.totalBudget(), 900);
dept.remove(e);
assertEq(dept.totalBudget(), 0);
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP ContractorNode Probe',
          description: 'Adds a brand-new ContractorNode implementing OrgNode into DepartmentComposite.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class ContractorNode : public OrgNode {
    int fee_;
public:
    explicit ContractorNode(int fee) : fee_(fee) {}
    int totalBudget() const override { return fee_; }
    bool hasPermission(const std::string& perm) const override { return perm == "contractor"; }
};
`,
              body: `
auto root = std::make_shared<DepartmentComposite>("Root");
root->add(std::make_shared<EmployeeLeaf>("A", 1000, std::vector<std::string>{"read"}));
root->add(std::make_shared<ContractorNode>(750));
assertEq(root->totalBudget(), 1750);
check(root->hasPermission("contractor"));
`,
            },
            python: `
class ContractorNode(sub.OrgNode):
    def __init__(self, fee): self._fee = fee
    def totalBudget(self): return self._fee
    def hasPermission(self, perm): return perm == "contractor"

root = sub.DepartmentComposite("Root")
root.add(sub.EmployeeLeaf("A", 1000, ["read"]))
root.add(ContractorNode(750))
assertEq(root.totalBudget(), 1750)
check(root.hasPermission("contractor"))
`,
            java: {
              decl: `
    static class ContractorNode implements OrgNode {
        private final int fee;
        ContractorNode(int fee) { this.fee = fee; }
        public int totalBudget() { return fee; }
        public boolean hasPermission(String perm) { return "contractor".equals(perm); }
    }
`,
              body: `
DepartmentComposite root = new DepartmentComposite("Root");
root.add(new EmployeeLeaf("A", 1000, Arrays.asList("read")));
root.add(new ContractorNode(750));
assertEq.accept(root.totalBudget(), 1750);
check.accept(root.hasPermission("contractor"));
`,
            },
            javascript: `
class ContractorNode extends sub.OrgNode {
    constructor(fee) { super(); this._fee = fee; }
    totalBudget() { return this._fee; }
    hasPermission(perm) { return perm === 'contractor'; }
}
const root = new sub.DepartmentComposite('Root');
root.add(new sub.EmployeeLeaf('A', 1000, ['read']));
root.add(new ContractorNode(750));
assertEq(root.totalBudget(), 1750);
check(root.hasPermission('contractor'));
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
#include <vector>
struct RawNode { std::string kind; int budget; std::vector<RawNode> children; };
class OrgCalculator {
public:
    int calc(const RawNode& n) {
        if (n.kind == "leaf") return n.budget;
        else { int s = 0; for (auto& c : n.children) s += calc(c); return s; }
    }
};
`,
      python: `class OrgCalculator:
    def calc(self, node):
        if node["kind"] == "leaf": return node["budget"]
        elif node["kind"] == "dept": return sum(self.calc(c) for c in node["children"])
        return 0
`,
      java: `import java.util.*;
class OrgCalculator {
    int calc(String kind, int budget) {
        if ("leaf".equals(kind)) return budget;
        return 0;
    }
}
`,
      javascript: `'use strict';
class OrgCalculator {
    calc(node) {
        if (node.kind === 'leaf') return node.budget;
        else if (node.kind === 'dept') return node.children.reduce((a, c) => a + this.calc(c), 0);
        return 0;
    }
}
module.exports = { OrgCalculator };
`,
    },
    referenceSolutions: {
      cpp: `#include <algorithm>
#include <memory>
#include <string>
#include <vector>

class OrgNode {
public:
    virtual ~OrgNode() = default;
    virtual int totalBudget() const = 0;
    virtual bool hasPermission(const std::string& perm) const = 0;
};

class EmployeeLeaf : public OrgNode {
    std::string name_;
    int budget_;
    std::vector<std::string> perms_;
public:
    EmployeeLeaf(std::string name, int budget, std::vector<std::string> perms)
        : name_(std::move(name)), budget_(budget), perms_(std::move(perms)) {}
    int totalBudget() const override { return budget_; }
    bool hasPermission(const std::string& perm) const override {
        return std::find(perms_.begin(), perms_.end(), perm) != perms_.end();
    }
};

class DepartmentComposite : public OrgNode {
    std::string name_;
    std::vector<std::shared_ptr<OrgNode>> children_;
public:
    explicit DepartmentComposite(std::string name) : name_(std::move(name)) {}
    void add(std::shared_ptr<OrgNode> node) { children_.push_back(std::move(node)); }
    void remove(const std::shared_ptr<OrgNode>& node) {
        children_.erase(std::remove(children_.begin(), children_.end(), node), children_.end());
    }
    int totalBudget() const override {
        int sum = 0;
        for (const auto& c : children_) sum += c->totalBudget();
        return sum;
    }
    bool hasPermission(const std::string& perm) const override {
        for (const auto& c : children_) {
            if (c->hasPermission(perm)) return true;
        }
        return false;
    }
};
`,
      python: `from abc import ABC, abstractmethod

class OrgNode(ABC):
    @abstractmethod
    def totalBudget(self): raise NotImplementedError
    @abstractmethod
    def hasPermission(self, perm): raise NotImplementedError

class EmployeeLeaf(OrgNode):
    def __init__(self, name, budget, perms):
        self._name = name
        self._budget = budget
        self._perms = set(perms)

    def totalBudget(self): return self._budget
    def hasPermission(self, perm): return perm in self._perms

class DepartmentComposite(OrgNode):
    def __init__(self, name):
        self._name = name
        self._children = []

    def add(self, node):
        self._children.append(node)

    def remove(self, node):
        self._children = [c for c in self._children if c is not node]

    def totalBudget(self):
        return sum(c.totalBudget() for c in self._children)

    def hasPermission(self, perm):
        return any(c.hasPermission(perm) for c in self._children)
`,
      java: `import java.util.*;

interface OrgNode {
    int totalBudget();
    boolean hasPermission(String perm);
}

class EmployeeLeaf implements OrgNode {
    private final String name;
    private final int budget;
    private final Set<String> perms;

    public EmployeeLeaf(String name, int budget, List<String> perms) {
        this.name = name;
        this.budget = budget;
        this.perms = new HashSet<>(perms);
    }
    public int totalBudget() { return budget; }
    public boolean hasPermission(String perm) { return perms.contains(perm); }
}

class DepartmentComposite implements OrgNode {
    private final String name;
    private final List<OrgNode> children = new ArrayList<>();

    public DepartmentComposite(String name) { this.name = name; }
    public void add(OrgNode node) { children.add(node); }
    public void remove(OrgNode node) { children.remove(node); }
    public int totalBudget() {
        int sum = 0;
        for (OrgNode c : children) sum += c.totalBudget();
        return sum;
    }
    public boolean hasPermission(String perm) {
        for (OrgNode c : children) if (c.hasPermission(perm)) return true;
        return false;
    }
}
`,
      javascript: `'use strict';
class OrgNode {
    totalBudget() { throw new Error('Abstract'); }
    hasPermission() { throw new Error('Abstract'); }
}
class EmployeeLeaf extends OrgNode {
    constructor(name, budget, perms) {
        super();
        this._name = name;
        this._budget = budget;
        this._perms = new Set(perms);
    }
    totalBudget() { return this._budget; }
    hasPermission(perm) { return this._perms.has(perm); }
}
class DepartmentComposite extends OrgNode {
    constructor(name) {
        super();
        this._name = name;
        this._children = [];
    }
    add(node) { this._children.push(node); }
    remove(node) { this._children = this._children.filter((c) => c !== node); }
    totalBudget() { return this._children.reduce((acc, c) => acc + c.totalBudget(), 0); }
    hasPermission(perm) { return this._children.some((c) => c.hasPermission(perm)); }
}
module.exports = { OrgNode, EmployeeLeaf, DepartmentComposite };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: public children + type-cast dispatch
        `#include <memory>
#include <string>
#include <vector>
class OrgNode { public: virtual ~OrgNode() = default; virtual int totalBudget() const = 0; virtual bool hasPermission(const std::string&) const = 0; };
class EmployeeLeaf : public OrgNode { int b; public: EmployeeLeaf(std::string, int b, std::vector<std::string>) : b(b) {} int totalBudget() const override { return b; } bool hasPermission(const std::string&) const override { return false; } };
class DepartmentComposite : public OrgNode {
public:
    std::vector<std::shared_ptr<OrgNode>> children;
    explicit DepartmentComposite(std::string) {}
    void add(std::shared_ptr<OrgNode> n) { children.push_back(n); }
    void remove(const std::shared_ptr<OrgNode>&) {}
    int totalBudget() const override { return 0; }
    bool hasPermission(const std::string&) const override { return false; }
};
`,
        // Mutant 2: caches budget on add() and ignores remove() (fails Phase B)
        `#include <memory>
#include <string>
#include <vector>
class OrgNode { public: virtual ~OrgNode() = default; virtual int totalBudget() const = 0; virtual bool hasPermission(const std::string&) const = 0; };
class EmployeeLeaf : public OrgNode { int b; public: EmployeeLeaf(std::string, int b, std::vector<std::string>) : b(b) {} int totalBudget() const override { return b; } bool hasPermission(const std::string&) const override { return true; } };
class DepartmentComposite : public OrgNode {
    std::vector<std::shared_ptr<OrgNode>> children_;
    int cached_ = 0;
public:
    explicit DepartmentComposite(std::string) {}
    void add(std::shared_ptr<OrgNode> n) { cached_ += n->totalBudget(); children_.push_back(std::move(n)); }
    void remove(const std::shared_ptr<OrgNode>&) {}
    int totalBudget() const override { return cached_; }
    bool hasPermission(const std::string& p) const override { for (auto& c : children_) if (c->hasPermission(p)) return true; return false; }
};
`,
      ],
      python: [
        `from abc import ABC
class OrgNode(ABC):
    def totalBudget(self): raise NotImplementedError
    def hasPermission(self, p): raise NotImplementedError
class EmployeeLeaf(OrgNode):
    def __init__(self, n, b, p): self._b = b
    def totalBudget(self): return self._b
    def hasPermission(self, p): return False
class DepartmentComposite(OrgNode):
    def __init__(self, n): self.children = []
    def add(self, n): self.children.append(n)
    def remove(self, n): pass
    def totalBudget(self): return sum(c.totalBudget() for c in self.children)
    def hasPermission(self, p): return False
`,
        `from abc import ABC, abstractmethod
class OrgNode(ABC):
    @abstractmethod
    def totalBudget(self): raise NotImplementedError
    @abstractmethod
    def hasPermission(self, p): raise NotImplementedError
class EmployeeLeaf(OrgNode):
    def __init__(self, n, b, p): self._b = b; self._p = p
    def totalBudget(self): return self._b
    def hasPermission(self, p): return p in self._p
class DepartmentComposite(OrgNode):
    def __init__(self, n): self._children = []
    def add(self, n): self._children.append(n)
    def remove(self, n): pass
    def totalBudget(self): return sum(c.totalBudget() for c in self._children)
    def hasPermission(self, p): return any(c.hasPermission(p) for c in self._children)
`,
      ],
      java: [
        `import java.util.*;
interface OrgNode { int totalBudget(); boolean hasPermission(String p); }
class EmployeeLeaf implements OrgNode {
    private final int b;
    public EmployeeLeaf(String n, int b, List<String> p) { this.b = b; }
    public int totalBudget() { return b; }
    public boolean hasPermission(String p) { return false; }
}
class DepartmentComposite implements OrgNode {
    public List<OrgNode> children = new ArrayList<>();
    public DepartmentComposite(String n) {}
    public void add(OrgNode n) { children.add(n); }
    public void remove(OrgNode n) {}
    public int totalBudget() { int s = 0; for (OrgNode c : children) s += c.totalBudget(); return s; }
    public boolean hasPermission(String p) { return false; }
}
`,
        `import java.util.*;
interface OrgNode { int totalBudget(); boolean hasPermission(String p); }
class EmployeeLeaf implements OrgNode {
    private final int b; private final List<String> p;
    public EmployeeLeaf(String n, int b, List<String> p) { this.b = b; this.p = p; }
    public int totalBudget() { return b; }
    public boolean hasPermission(String perm) { return p.contains(perm); }
}
class DepartmentComposite implements OrgNode {
    private final List<OrgNode> children = new ArrayList<>();
    public DepartmentComposite(String n) {}
    public void add(OrgNode n) { children.add(n); }
    public void remove(OrgNode n) {}
    public int totalBudget() { int s = 0; for (OrgNode c : children) s += c.totalBudget(); return s; }
    public boolean hasPermission(String perm) { for (OrgNode c : children) if (c.hasPermission(perm)) return true; return false; }
}
`,
      ],
      javascript: [
        `'use strict';
class OrgNode { totalBudget() {} hasPermission() {} }
class EmployeeLeaf extends OrgNode {
    constructor(n, b) { super(); this._b = b; }
    totalBudget() { return this._b; }
    hasPermission() { return false; }
}
class DepartmentComposite extends OrgNode {
    constructor() { super(); this.children = []; }
    add(n) { this.children.push(n); }
    remove() {}
    totalBudget() { return this.children.reduce((a, c) => a + c.totalBudget(), 0); }
    hasPermission() { return false; }
}
module.exports = { OrgNode, EmployeeLeaf, DepartmentComposite };
`,
        `'use strict';
class OrgNode { totalBudget() { throw new Error('Abstract'); } hasPermission() { throw new Error('Abstract'); } }
class EmployeeLeaf extends OrgNode {
    constructor(n, b, p) { super(); this._b = b; this._p = new Set(p); }
    totalBudget() { return this._b; }
    hasPermission(perm) { return this._p.has(perm); }
}
class DepartmentComposite extends OrgNode {
    constructor() { super(); this._children = []; }
    add(n) { this._children.push(n); }
    remove() {}
    totalBudget() { return this._children.reduce((a, c) => a + c.totalBudget(), 0); }
    hasPermission(perm) { return this._children.some((c) => c.hasPermission(perm)); }
}
module.exports = { OrgNode, EmployeeLeaf, DepartmentComposite };
`,
      ],
    },
    editorial: {
      vi: 'Composite biểu diễn nhân sự và phòng ban qua cùng giao diện `OrgNode`, nhờ vậy tổng hợp và kiểm tra quyền hoạt động đệ quy đồng nhất.',
      en: 'Composite unifies leaves and nested departments under `OrgNode` so aggregation and authorization traverse arbitrarily deep trees uniformly.',
    },
  },

  {
    slug: '09-facade-checkout-orchestrator',
    title: 'Facade: Điều phối thanh toán đa dịch vụ có hoàn tác',
    difficulty: 'easy',
    tags: ['design-pattern', 'structural', 'facade', 'rollback'],
    statement: {
      vi: '`StorefrontController` hiện đang tự khởi tạo và điều phối `InventoryService`, `PaymentGateway`, `ShippingLabeler` với logic rollback rắc rối. Hãy tái cấu trúc theo **Facade**:\n- Giữ subsystem abstractions: `InventoryService` (`reserve(sku, qty)`, `release(sku, qty)`), `PaymentGateway` (`pay(cardToken, amountCents)`), `ShippingLabeler` (`createLabel(sku, qty)`).\n- `CheckoutFacade` nhận 3 dịch vụ, thực hiện `placeOrder(sku, qty, priceCents, cardToken)`: đặt giữ hàng (`reserve`), thanh toán (`pay`). Nếu thanh toán thất bại (`false`), PHẢI gọi `release` để hoàn tác kho và KHÔNG gọi `createLabel`, trả `"PAYMENT_FAILED"`. Nếu đặt giữ hàng thất bại, trả `"OUT_OF_STOCK"`. Thành công trả `"CONFIRMED:<label>"`.\n- `StorefrontController` chỉ phụ thuộc `CheckoutFacade`.',
      en: 'Refactor `StorefrontController` to **Facade**: `CheckoutFacade` orchestrating `InventoryService`, `PaymentGateway`, and `ShippingLabeler` with compensating inventory rollback on payment failure, while keeping `StorefrontController` decoupled from subsystems.',
    },
    samples: [{ input: { sku: 'book', qty: 2, card: 'ok' }, expected: 'CONFIRMED:LBL-book-2' }],
    testcases: [
      { id: 'case-01', input: { sku: 'book', qty: 2, card: 'ok' }, expected: 'CONFIRMED:LBL-book-2', hidden: false },
      { id: 'case-02', input: { sku: 'book', qty: 2, card: 'fail' }, expected: 'PAYMENT_FAILED', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'facade-checkout-orchestrator',
      patternName: 'Facade',
      patternFamily: 'structural',
      antiPattern: { name: 'Subsystem Sprawl in Controller', smell: 'StorefrontController directly constructs and orchestrates 3 subsystems' },
      umlGraph: {
        nodes: [
          { id: 'InventoryService', label: 'InventoryService', stereotype: 'interface' },
          { id: 'PaymentGateway', label: 'PaymentGateway', stereotype: 'interface' },
          { id: 'ShippingLabeler', label: 'ShippingLabeler', stereotype: 'interface' },
          { id: 'CheckoutFacade', label: 'CheckoutFacade' },
          { id: 'StorefrontController', label: 'StorefrontController' },
        ],
        edges: [
          { from: 'StorefrontController', to: 'CheckoutFacade', kind: 'uses' },
          { from: 'CheckoutFacade', to: 'InventoryService', kind: 'uses' },
          { from: 'CheckoutFacade', to: 'PaymentGateway', kind: 'uses' },
          { from: 'CheckoutFacade', to: 'ShippingLabeler', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'StorefrontController', to: 'CheckoutFacade', message: 'placeOrder(...)' },
        { step: 2, from: 'CheckoutFacade', to: 'InventoryService', message: 'reserve / release on failure' },
        { step: 3, from: 'CheckoutFacade', to: 'PaymentGateway', message: 'pay' },
        { step: 4, from: 'CheckoutFacade', to: 'ShippingLabeler', message: 'createLabel' },
      ],
      tradeoffs: {
        pros: ['Simplifies controller API and centralizes rollback policy', 'Hides subsystem sequencing'],
        cons: ['Can grow into a god-object if not kept focused on one workflow'],
        whenToUse: 'When clients need a simple, transactionally coordinated entry point over multiple subsystems.',
      },
      structuralRules: [
        {
          id: 'declare-facade-types',
          kind: 'require_declarations',
          classes: ['InventoryService', 'PaymentGateway', 'ShippingLabeler', 'CheckoutFacade', 'StorefrontController'],
          methods: [
            { name: 'placeOrder', owner: 'CheckoutFacade' },
            { name: 'submit', owner: 'StorefrontController' },
          ],
        },
        { id: 'no-mode-switch-in-facade', kind: 'forbid_type_dispatch', targets: ['CheckoutFacade', 'StorefrontController'] },
        {
          id: 'controller-decoupled-from-subsystems',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['StorefrontController'],
          forbiddenConcretes: ['InventoryService', 'PaymentGateway', 'ShippingLabeler', 'DefaultInventoryService', 'DefaultPaymentGateway', 'DefaultShippingLabeler'],
        },
        {
          id: 'facade-and-controller-delegate',
          kind: 'require_delegation',
          fromClasses: ['CheckoutFacade', 'StorefrontController'],
          delegatedMethods: ['placeOrder', 'reserve', 'pay', 'createLabel'],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Happy path and out-of-stock handling work end to end.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
auto inv = std::make_shared<DefaultInventoryService>(5);
auto pay = std::make_shared<DefaultPaymentGateway>();
auto ship = std::make_shared<DefaultShippingLabeler>();
auto facade = std::make_shared<CheckoutFacade>(inv, pay, ship);
StorefrontController ctrl(facade);
assertEq(ctrl.submit("book", 2, 1000, "ok"), std::string("CONFIRMED:LBL-book-2"));
assertEq(ctrl.submit("book", 10, 1000, "ok"), std::string("OUT_OF_STOCK"));
`,
            },
            python: `
inv = sub.DefaultInventoryService(5)
pay = sub.DefaultPaymentGateway()
ship = sub.DefaultShippingLabeler()
ctrl = sub.StorefrontController(sub.CheckoutFacade(inv, pay, ship))
assertEq(ctrl.submit("book", 2, 1000, "ok"), "CONFIRMED:LBL-book-2")
assertEq(ctrl.submit("book", 10, 1000, "ok"), "OUT_OF_STOCK")
`,
            java: {
              body: `
DefaultInventoryService inv = new DefaultInventoryService(5);
DefaultPaymentGateway pay = new DefaultPaymentGateway();
DefaultShippingLabeler ship = new DefaultShippingLabeler();
StorefrontController ctrl = new StorefrontController(new CheckoutFacade(inv, pay, ship));
assertEq.accept(ctrl.submit("book", 2, 1000, "ok"), "CONFIRMED:LBL-book-2");
assertEq.accept(ctrl.submit("book", 10, 1000, "ok"), "OUT_OF_STOCK");
`,
            },
            javascript: `
const inv = new sub.DefaultInventoryService(5);
const pay = new sub.DefaultPaymentGateway();
const ship = new sub.DefaultShippingLabeler();
const ctrl = new sub.StorefrontController(new sub.CheckoutFacade(inv, pay, ship));
assertEq(ctrl.submit('book', 2, 1000, 'ok'), 'CONFIRMED:LBL-book-2');
assertEq(ctrl.submit('book', 10, 1000, 'ok'), 'OUT_OF_STOCK');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Compensating Rollback Invariant',
          description: 'Payment failure releases reserved stock and never creates a shipping label.',
          totalCount: 3,
          driver: {
            cpp: {
              body: `
auto inv = std::make_shared<DefaultInventoryService>(4);
auto pay = std::make_shared<DefaultPaymentGateway>();
auto ship = std::make_shared<DefaultShippingLabeler>();
CheckoutFacade facade(inv, pay, ship);
assertEq(facade.placeOrder("book", 3, 500, "DECLINE"), std::string("PAYMENT_FAILED"));
assertEq(inv->available(), 4);
assertEq(ship->labelCount(), 0);
`,
            },
            python: `
inv = sub.DefaultInventoryService(4)
pay = sub.DefaultPaymentGateway()
ship = sub.DefaultShippingLabeler()
facade = sub.CheckoutFacade(inv, pay, ship)
assertEq(facade.placeOrder("book", 3, 500, "DECLINE"), "PAYMENT_FAILED")
assertEq(inv.available(), 4)
assertEq(ship.labelCount(), 0)
`,
            java: {
              body: `
DefaultInventoryService inv = new DefaultInventoryService(4);
DefaultPaymentGateway pay = new DefaultPaymentGateway();
DefaultShippingLabeler ship = new DefaultShippingLabeler();
CheckoutFacade facade = new CheckoutFacade(inv, pay, ship);
assertEq.accept(facade.placeOrder("book", 3, 500, "DECLINE"), "PAYMENT_FAILED");
assertEq.accept(inv.available(), 4);
assertEq.accept(ship.labelCount(), 0);
`,
            },
            javascript: `
const inv = new sub.DefaultInventoryService(4);
const pay = new sub.DefaultPaymentGateway();
const ship = new sub.DefaultShippingLabeler();
const facade = new sub.CheckoutFacade(inv, pay, ship);
assertEq(facade.placeOrder('book', 3, 500, 'DECLINE'), 'PAYMENT_FAILED');
assertEq(inv.available(), 4);
assertEq(ship.labelCount(), 0);
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Custom Subsystem Injection Probe',
          description: 'Injects custom ShippingLabeler/PaymentGateway mocks into CheckoutFacade.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class ExpressShippingLabeler : public ShippingLabeler {
public:
    std::string createLabel(const std::string& sku, int qty) override {
        return "EXP-" + sku + "-" + std::to_string(qty);
    }
};
`,
              body: `
auto inv = std::make_shared<DefaultInventoryService>(5);
auto pay = std::make_shared<DefaultPaymentGateway>();
auto ship = std::make_shared<ExpressShippingLabeler>();
StorefrontController ctrl(std::make_shared<CheckoutFacade>(inv, pay, ship));
assertEq(ctrl.submit("pen", 2, 100, "ok"), std::string("CONFIRMED:EXP-pen-2"));
assertEq(inv->available(), 3);
`,
            },
            python: `
class ExpressShippingLabeler(sub.ShippingLabeler):
    def createLabel(self, sku, qty): return f"EXP-{sku}-{qty}"

inv = sub.DefaultInventoryService(5)
pay = sub.DefaultPaymentGateway()
ctrl = sub.StorefrontController(sub.CheckoutFacade(inv, pay, ExpressShippingLabeler()))
assertEq(ctrl.submit("pen", 2, 100, "ok"), "CONFIRMED:EXP-pen-2")
assertEq(inv.available(), 3)
`,
            java: {
              decl: `
    static class ExpressShippingLabeler implements ShippingLabeler {
        public String createLabel(String sku, int qty) { return "EXP-" + sku + "-" + qty; }
    }
`,
              body: `
DefaultInventoryService inv = new DefaultInventoryService(5);
DefaultPaymentGateway pay = new DefaultPaymentGateway();
StorefrontController ctrl = new StorefrontController(new CheckoutFacade(inv, pay, new ExpressShippingLabeler()));
assertEq.accept(ctrl.submit("pen", 2, 100, "ok"), "CONFIRMED:EXP-pen-2");
assertEq.accept(inv.available(), 3);
`,
            },
            javascript: `
class ExpressShippingLabeler extends sub.ShippingLabeler {
    createLabel(sku, qty) { return \`EXP-\${sku}-\${qty}\`; }
}
const inv = new sub.DefaultInventoryService(5);
const pay = new sub.DefaultPaymentGateway();
const ctrl = new sub.StorefrontController(new sub.CheckoutFacade(inv, pay, new ExpressShippingLabeler()));
assertEq(ctrl.submit('pen', 2, 100, 'ok'), 'CONFIRMED:EXP-pen-2');
assertEq(inv.available(), 3);
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class DefaultInventoryService { public: bool reserve(const std::string&, int) { return true; } void release(const std::string&, int) {} };
class DefaultPaymentGateway { public: bool pay(const std::string& t, int) { return t == "ok"; } };
class DefaultShippingLabeler { public: std::string createLabel(const std::string& s, int q) { return "LBL-" + s + "-" + std::to_string(q); } };
class StorefrontController {
public:
    std::string submit(const std::string& s, int q, int p, const std::string& t) {
        DefaultInventoryService inv; DefaultPaymentGateway pay; DefaultShippingLabeler ship;
        inv.reserve(s, q);
        if (pay.pay(t, p)) return "CONFIRMED:" + ship.createLabel(s, q);
        return "PAYMENT_FAILED";
    }
};
`,
      python: `class DefaultInventoryService:
    def reserve(self, s, q): return True
class DefaultPaymentGateway:
    def pay(self, t, p): return t == "ok"
class DefaultShippingLabeler:
    def createLabel(self, s, q): return f"LBL-{s}-{q}"
class StorefrontController:
    def submit(self, s, q, p, t):
        inv = DefaultInventoryService(); pay = DefaultPaymentGateway(); ship = DefaultShippingLabeler()
        inv.reserve(s, q)
        if pay.pay(t, p): return "CONFIRMED:" + ship.createLabel(s, q)
        return "PAYMENT_FAILED"
`,
      java: `class DefaultInventoryService { boolean reserve(String s, int q) { return true; } }
class DefaultPaymentGateway { boolean pay(String t, int p) { return "ok".equals(t); } }
class DefaultShippingLabeler { String createLabel(String s, int q) { return "LBL-" + s + "-" + q; } }
class StorefrontController {
    String submit(String s, int q, int p, String t) {
        DefaultInventoryService inv = new DefaultInventoryService();
        DefaultPaymentGateway pay = new DefaultPaymentGateway();
        DefaultShippingLabeler ship = new DefaultShippingLabeler();
        inv.reserve(s, q);
        if (pay.pay(t, p)) return "CONFIRMED:" + ship.createLabel(s, q);
        return "PAYMENT_FAILED";
    }
}
`,
      javascript: `'use strict';
class DefaultInventoryService { reserve() { return true; } }
class DefaultPaymentGateway { pay(t) { return t === 'ok'; } }
class DefaultShippingLabeler { createLabel(s, q) { return \`LBL-\${s}-\${q}\`; } }
class StorefrontController {
    submit(s, q, p, t) {
        const inv = new DefaultInventoryService(); const pay = new DefaultPaymentGateway(); const ship = new DefaultShippingLabeler();
        inv.reserve(s, q);
        if (pay.pay(t, p)) return 'CONFIRMED:' + ship.createLabel(s, q);
        return 'PAYMENT_FAILED';
    }
}
module.exports = { DefaultInventoryService, DefaultPaymentGateway, DefaultShippingLabeler, StorefrontController };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

class InventoryService {
public:
    virtual ~InventoryService() = default;
    virtual bool reserve(const std::string& sku, int qty) = 0;
    virtual void release(const std::string& sku, int qty) = 0;
};

class PaymentGateway {
public:
    virtual ~PaymentGateway() = default;
    virtual bool pay(const std::string& cardToken, int amountCents) = 0;
};

class ShippingLabeler {
public:
    virtual ~ShippingLabeler() = default;
    virtual std::string createLabel(const std::string& sku, int qty) = 0;
};

class DefaultInventoryService : public InventoryService {
    int stock_;
public:
    explicit DefaultInventoryService(int stock) : stock_(stock) {}
    bool reserve(const std::string&, int qty) override {
        if (qty <= 0 || qty > stock_) return false;
        stock_ -= qty;
        return true;
    }
    void release(const std::string&, int qty) override { stock_ += qty; }
    int available() const { return stock_; }
};

class DefaultPaymentGateway : public PaymentGateway {
public:
    bool pay(const std::string& cardToken, int amountCents) override {
        return cardToken != "DECLINE" && amountCents > 0;
    }
};

class DefaultShippingLabeler : public ShippingLabeler {
    int labels_ = 0;
public:
    std::string createLabel(const std::string& sku, int qty) override {
        labels_++;
        return "LBL-" + sku + "-" + std::to_string(qty);
    }
    int labelCount() const { return labels_; }
};

class CheckoutFacade {
    std::shared_ptr<InventoryService> inv_;
    std::shared_ptr<PaymentGateway> pay_;
    std::shared_ptr<ShippingLabeler> ship_;
public:
    CheckoutFacade(std::shared_ptr<InventoryService> inv, std::shared_ptr<PaymentGateway> pay, std::shared_ptr<ShippingLabeler> ship)
        : inv_(std::move(inv)), pay_(std::move(pay)), ship_(std::move(ship)) {}

    std::string placeOrder(const std::string& sku, int qty, int priceCents, const std::string& cardToken) {
        if (!inv_->reserve(sku, qty)) return "OUT_OF_STOCK";
        if (!pay_->pay(cardToken, qty * priceCents)) {
            inv_->release(sku, qty);
            return "PAYMENT_FAILED";
        }
        return "CONFIRMED:" + ship_->createLabel(sku, qty);
    }
};

class StorefrontController {
    std::shared_ptr<CheckoutFacade> facade_;
public:
    explicit StorefrontController(std::shared_ptr<CheckoutFacade> facade) : facade_(std::move(facade)) {}
    std::string submit(const std::string& sku, int qty, int priceCents, const std::string& cardToken) {
        return facade_->placeOrder(sku, qty, priceCents, cardToken);
    }
};
`,
      python: `from abc import ABC, abstractmethod

class InventoryService(ABC):
    @abstractmethod
    def reserve(self, sku, qty): raise NotImplementedError
    @abstractmethod
    def release(self, sku, qty): raise NotImplementedError

class PaymentGateway(ABC):
    @abstractmethod
    def pay(self, cardToken, amountCents): raise NotImplementedError

class ShippingLabeler(ABC):
    @abstractmethod
    def createLabel(self, sku, qty): raise NotImplementedError

class DefaultInventoryService(InventoryService):
    def __init__(self, stock): self._stock = stock
    def reserve(self, sku, qty):
        if qty <= 0 or qty > self._stock: return False
        self._stock -= qty
        return True
    def release(self, sku, qty): self._stock += qty
    def available(self): return self._stock

class DefaultPaymentGateway(PaymentGateway):
    def pay(self, cardToken, amountCents):
        return cardToken != "DECLINE" and amountCents > 0

class DefaultShippingLabeler(ShippingLabeler):
    def __init__(self): self._labels = 0
    def createLabel(self, sku, qty):
        self._labels += 1
        return f"LBL-{sku}-{qty}"
    def labelCount(self): return self._labels

class CheckoutFacade:
    def __init__(self, inv, pay, ship):
        self._inv = inv
        self._pay = pay
        self._ship = ship

    def placeOrder(self, sku, qty, priceCents, cardToken):
        if not self._inv.reserve(sku, qty):
            return "OUT_OF_STOCK"
        if not self._pay.pay(cardToken, qty * priceCents):
            self._inv.release(sku, qty)
            return "PAYMENT_FAILED"
        return f"CONFIRMED:{self._ship.createLabel(sku, qty)}"

class StorefrontController:
    def __init__(self, facade):
        self._facade = facade

    def submit(self, sku, qty, priceCents, cardToken):
        return self._facade.placeOrder(sku, qty, priceCents, cardToken)
`,
      java: `interface InventoryService { boolean reserve(String sku, int qty); void release(String sku, int qty); }
interface PaymentGateway { boolean pay(String cardToken, int amountCents); }
interface ShippingLabeler { String createLabel(String sku, int qty); }

class DefaultInventoryService implements InventoryService {
    private int stock;
    public DefaultInventoryService(int stock) { this.stock = stock; }
    public boolean reserve(String sku, int qty) {
        if (qty <= 0 || qty > stock) return false;
        stock -= qty;
        return true;
    }
    public void release(String sku, int qty) { stock += qty; }
    public int available() { return stock; }
}

class DefaultPaymentGateway implements PaymentGateway {
    public boolean pay(String cardToken, int amountCents) {
        return !"DECLINE".equals(cardToken) && amountCents > 0;
    }
}

class DefaultShippingLabeler implements ShippingLabeler {
    private int labels = 0;
    public String createLabel(String sku, int qty) {
        labels++;
        return "LBL-" + sku + "-" + qty;
    }
    public int labelCount() { return labels; }
}

class CheckoutFacade {
    private final InventoryService inv;
    private final PaymentGateway pay;
    private final ShippingLabeler ship;
    public CheckoutFacade(InventoryService inv, PaymentGateway pay, ShippingLabeler ship) {
        this.inv = inv; this.pay = pay; this.ship = ship;
    }
    public String placeOrder(String sku, int qty, int priceCents, String cardToken) {
        if (!inv.reserve(sku, qty)) return "OUT_OF_STOCK";
        if (!pay.pay(cardToken, qty * priceCents)) {
            inv.release(sku, qty);
            return "PAYMENT_FAILED";
        }
        return "CONFIRMED:" + ship.createLabel(sku, qty);
    }
}

class StorefrontController {
    private final CheckoutFacade facade;
    public StorefrontController(CheckoutFacade facade) { this.facade = facade; }
    public String submit(String sku, int qty, int priceCents, String cardToken) {
        return facade.placeOrder(sku, qty, priceCents, cardToken);
    }
}
`,
      javascript: `'use strict';
class InventoryService { reserve() {} release() {} }
class PaymentGateway { pay() {} }
class ShippingLabeler { createLabel() {} }
class DefaultInventoryService extends InventoryService {
    constructor(stock) { super(); this._stock = stock; }
    reserve(_sku, qty) {
        if (qty <= 0 || qty > this._stock) return false;
        this._stock -= qty;
        return true;
    }
    release(_sku, qty) { this._stock += qty; }
    available() { return this._stock; }
}
class DefaultPaymentGateway extends PaymentGateway {
    pay(cardToken, amountCents) { return cardToken !== 'DECLINE' && amountCents > 0; }
}
class DefaultShippingLabeler extends ShippingLabeler {
    constructor() { super(); this._labels = 0; }
    createLabel(sku, qty) { this._labels++; return \`LBL-\${sku}-\${qty}\`; }
    labelCount() { return this._labels; }
}
class CheckoutFacade {
    constructor(inv, pay, ship) { this._inv = inv; this._pay = pay; this._ship = ship; }
    placeOrder(sku, qty, priceCents, cardToken) {
        if (!this._inv.reserve(sku, qty)) return 'OUT_OF_STOCK';
        if (!this._pay.pay(cardToken, qty * priceCents)) {
            this._inv.release(sku, qty);
            return 'PAYMENT_FAILED';
        }
        return \`CONFIRMED:\${this._ship.createLabel(sku, qty)}\`;
    }
}
class StorefrontController {
    constructor(facade) { this._facade = facade; }
    submit(sku, qty, priceCents, cardToken) {
        return this._facade.placeOrder(sku, qty, priceCents, cardToken);
    }
}
module.exports = {
    InventoryService, PaymentGateway, ShippingLabeler,
    DefaultInventoryService, DefaultPaymentGateway, DefaultShippingLabeler,
    CheckoutFacade, StorefrontController,
};
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: StorefrontController tightly coupled to DefaultInventoryService (TIGHT_CONCRETE_COUPLING)
        `#include <memory>
#include <string>
class InventoryService { public: virtual ~InventoryService() = default; virtual bool reserve(const std::string&, int) = 0; virtual void release(const std::string&, int) = 0; };
class PaymentGateway { public: virtual ~PaymentGateway() = default; virtual bool pay(const std::string&, int) = 0; };
class ShippingLabeler { public: virtual ~ShippingLabeler() = default; virtual std::string createLabel(const std::string&, int) = 0; };
class DefaultInventoryService : public InventoryService { int s; public: explicit DefaultInventoryService(int s) : s(s) {} bool reserve(const std::string&, int q) override { s -= q; return true; } void release(const std::string&, int q) override { s += q; } int available() const { return s; } };
class DefaultPaymentGateway : public PaymentGateway { public: bool pay(const std::string& t, int) override { return t != "DECLINE"; } };
class DefaultShippingLabeler : public ShippingLabeler { public: std::string createLabel(const std::string& s, int q) override { return "LBL-" + s + "-" + std::to_string(q); } int labelCount() const { return 0; } };
class CheckoutFacade {
    std::shared_ptr<InventoryService> i; std::shared_ptr<PaymentGateway> p; std::shared_ptr<ShippingLabeler> sh;
public:
    CheckoutFacade(std::shared_ptr<InventoryService> i, std::shared_ptr<PaymentGateway> p, std::shared_ptr<ShippingLabeler> sh) : i(i), p(p), sh(sh) {}
    std::string placeOrder(const std::string& s, int q, int pc, const std::string& t) { return "CONFIRMED:" + sh->createLabel(s, q); }
};
class StorefrontController {
    std::shared_ptr<CheckoutFacade> f;
public:
    explicit StorefrontController(std::shared_ptr<CheckoutFacade> f) : f(f) {}
    std::string submit(const std::string& s, int q, int pc, const std::string& t) {
        DefaultInventoryService inv(1);
        return f->placeOrder(s, q, pc, t);
    }
};
`,
        // Mutant 2: CheckoutFacade forgets inv->release() on payment failure (fails Phase B rollback)
        `#include <memory>
#include <string>
class InventoryService { public: virtual ~InventoryService() = default; virtual bool reserve(const std::string&, int) = 0; virtual void release(const std::string&, int) = 0; };
class PaymentGateway { public: virtual ~PaymentGateway() = default; virtual bool pay(const std::string&, int) = 0; };
class ShippingLabeler { public: virtual ~ShippingLabeler() = default; virtual std::string createLabel(const std::string&, int) = 0; };
class DefaultInventoryService : public InventoryService { int s; public: explicit DefaultInventoryService(int s) : s(s) {} bool reserve(const std::string&, int q) override { if (q > s) return false; s -= q; return true; } void release(const std::string&, int q) override { s += q; } int available() const { return s; } };
class DefaultPaymentGateway : public PaymentGateway { public: bool pay(const std::string& t, int) override { return t != "DECLINE"; } };
class DefaultShippingLabeler : public ShippingLabeler { int l = 0; public: std::string createLabel(const std::string& s, int q) override { l++; return "LBL-" + s + "-" + std::to_string(q); } int labelCount() const { return l; } };
class CheckoutFacade {
    std::shared_ptr<InventoryService> i; std::shared_ptr<PaymentGateway> p; std::shared_ptr<ShippingLabeler> sh;
public:
    CheckoutFacade(std::shared_ptr<InventoryService> i, std::shared_ptr<PaymentGateway> p, std::shared_ptr<ShippingLabeler> sh) : i(i), p(p), sh(sh) {}
    std::string placeOrder(const std::string& s, int q, int pc, const std::string& t) {
        if (!i->reserve(s, q)) return "OUT_OF_STOCK";
        if (!p->pay(t, q * pc)) return "PAYMENT_FAILED";
        return "CONFIRMED:" + sh->createLabel(s, q);
    }
};
class StorefrontController {
    std::shared_ptr<CheckoutFacade> f;
public:
    explicit StorefrontController(std::shared_ptr<CheckoutFacade> f) : f(f) {}
    std::string submit(const std::string& s, int q, int pc, const std::string& t) { return f->placeOrder(s, q, pc, t); }
};
`,
      ],
      python: [
        `from abc import ABC
class InventoryService(ABC): pass
class PaymentGateway(ABC): pass
class ShippingLabeler(ABC): pass
class DefaultInventoryService(InventoryService):
    def __init__(self, s): self._s = s
    def reserve(self, s, q): return True
    def release(self, s, q): pass
    def available(self): return self._s
class DefaultPaymentGateway(PaymentGateway):
    def pay(self, t, a): return True
class DefaultShippingLabeler(ShippingLabeler):
    def createLabel(self, s, q): return f"LBL-{s}-{q}"
    def labelCount(self): return 0
class CheckoutFacade:
    def __init__(self, i, p, sh): self._i = i; self._p = p; self._sh = sh
    def placeOrder(self, s, q, pc, t): return "CONFIRMED:" + self._sh.createLabel(s, q)
class StorefrontController:
    def __init__(self, f): self._f = f
    def submit(self, s, q, pc, t):
        _ = DefaultInventoryService(1)
        return self._f.placeOrder(s, q, pc, t)
`,
        `from abc import ABC
class InventoryService(ABC): pass
class PaymentGateway(ABC): pass
class ShippingLabeler(ABC): pass
class DefaultInventoryService(InventoryService):
    def __init__(self, s): self._s = s
    def reserve(self, s, q):
        if q > self._s: return False
        self._s -= q; return True
    def release(self, s, q): self._s += q
    def available(self): return self._s
class DefaultPaymentGateway(PaymentGateway):
    def pay(self, t, a): return t != "DECLINE"
class DefaultShippingLabeler(ShippingLabeler):
    def __init__(self): self._l = 0
    def createLabel(self, s, q): self._l += 1; return f"LBL-{s}-{q}"
    def labelCount(self): return self._l
class CheckoutFacade:
    def __init__(self, i, p, sh): self._i = i; self._p = p; self._sh = sh
    def placeOrder(self, s, q, pc, t):
        if not self._i.reserve(s, q): return "OUT_OF_STOCK"
        if not self._p.pay(t, q * pc): return "PAYMENT_FAILED"
        return "CONFIRMED:" + self._sh.createLabel(s, q)
class StorefrontController:
    def __init__(self, f): self._f = f
    def submit(self, s, q, pc, t): return self._f.placeOrder(s, q, pc, t)
`,
      ],
      java: [
        `interface InventoryService { boolean reserve(String s, int q); void release(String s, int q); }
interface PaymentGateway { boolean pay(String t, int a); }
interface ShippingLabeler { String createLabel(String s, int q); }
class DefaultInventoryService implements InventoryService { int s; public DefaultInventoryService(int s) { this.s = s; } public boolean reserve(String s, int q) { return true; } public void release(String s, int q) {} public int available() { return s; } }
class DefaultPaymentGateway implements PaymentGateway { public boolean pay(String t, int a) { return true; } }
class DefaultShippingLabeler implements ShippingLabeler { public String createLabel(String s, int q) { return "LBL-" + s + "-" + q; } public int labelCount() { return 0; } }
class CheckoutFacade {
    private final InventoryService i; private final PaymentGateway p; private final ShippingLabeler sh;
    public CheckoutFacade(InventoryService i, PaymentGateway p, ShippingLabeler sh) { this.i = i; this.p = p; this.sh = sh; }
    public String placeOrder(String s, int q, int pc, String t) { return "CONFIRMED:" + sh.createLabel(s, q); }
}
class StorefrontController {
    private final CheckoutFacade f;
    public StorefrontController(CheckoutFacade f) { this.f = f; }
    public String submit(String s, int q, int pc, String t) {
        new DefaultInventoryService(1);
        return f.placeOrder(s, q, pc, t);
    }
}
`,
        `interface InventoryService { boolean reserve(String s, int q); void release(String s, int q); }
interface PaymentGateway { boolean pay(String t, int a); }
interface ShippingLabeler { String createLabel(String s, int q); }
class DefaultInventoryService implements InventoryService { private int s; public DefaultInventoryService(int s) { this.s = s; } public boolean reserve(String sk, int q) { if (q > s) return false; s -= q; return true; } public void release(String sk, int q) { s += q; } public int available() { return s; } }
class DefaultPaymentGateway implements PaymentGateway { public boolean pay(String t, int a) { return !"DECLINE".equals(t); } }
class DefaultShippingLabeler implements ShippingLabeler { private int l = 0; public String createLabel(String s, int q) { l++; return "LBL-" + s + "-" + q; } public int labelCount() { return l; } }
class CheckoutFacade {
    private final InventoryService i; private final PaymentGateway p; private final ShippingLabeler sh;
    public CheckoutFacade(InventoryService i, PaymentGateway p, ShippingLabeler sh) { this.i = i; this.p = p; this.sh = sh; }
    public String placeOrder(String s, int q, int pc, String t) {
        if (!i.reserve(s, q)) return "OUT_OF_STOCK";
        if (!p.pay(t, q * pc)) return "PAYMENT_FAILED";
        return "CONFIRMED:" + sh.createLabel(s, q);
    }
}
class StorefrontController {
    private final CheckoutFacade f;
    public StorefrontController(CheckoutFacade f) { this.f = f; }
    public String submit(String s, int q, int pc, String t) { return f.placeOrder(s, q, pc, t); }
}
`,
      ],
      javascript: [
        `'use strict';
class InventoryService {} class PaymentGateway {} class ShippingLabeler {}
class DefaultInventoryService extends InventoryService { constructor(s) { super(); this._s = s; } reserve() { return true; } release() {} available() { return this._s; } }
class DefaultPaymentGateway extends PaymentGateway { pay() { return true; } }
class DefaultShippingLabeler extends ShippingLabeler { createLabel(s, q) { return \`LBL-\${s}-\${q}\`; } labelCount() { return 0; } }
class CheckoutFacade {
    constructor(i, p, sh) { this._i = i; this._p = p; this._sh = sh; }
    placeOrder(s, q, pc, t) { return 'CONFIRMED:' + this._sh.createLabel(s, q); }
}
class StorefrontController {
    constructor(f) { this._f = f; }
    submit(s, q, pc, t) { new DefaultInventoryService(1); return this._f.placeOrder(s, q, pc, t); }
}
module.exports = { InventoryService, PaymentGateway, ShippingLabeler, DefaultInventoryService, DefaultPaymentGateway, DefaultShippingLabeler, CheckoutFacade, StorefrontController };
`,
        `'use strict';
class InventoryService {} class PaymentGateway {} class ShippingLabeler {}
class DefaultInventoryService extends InventoryService { constructor(s) { super(); this._s = s; } reserve(_s, q) { if (q > this._s) return false; this._s -= q; return true; } release(_s, q) { this._s += q; } available() { return this._s; } }
class DefaultPaymentGateway extends PaymentGateway { pay(t) { return t !== 'DECLINE'; } }
class DefaultShippingLabeler extends ShippingLabeler { constructor() { super(); this._l = 0; } createLabel(s, q) { this._l++; return \`LBL-\${s}-\${q}\`; } labelCount() { return this._l; } }
class CheckoutFacade {
    constructor(i, p, sh) { this._i = i; this._p = p; this._sh = sh; }
    placeOrder(s, q, pc, t) {
        if (!this._i.reserve(s, q)) return 'OUT_OF_STOCK';
        if (!this._p.pay(t, q * pc)) return 'PAYMENT_FAILED';
        return 'CONFIRMED:' + this._sh.createLabel(s, q);
    }
}
class StorefrontController {
    constructor(f) { this._f = f; }
    submit(s, q, pc, t) { return this._f.placeOrder(s, q, pc, t); }
}
module.exports = { InventoryService, PaymentGateway, ShippingLabeler, DefaultInventoryService, DefaultPaymentGateway, DefaultShippingLabeler, CheckoutFacade, StorefrontController };
`,
      ],
    },
    editorial: {
      vi: 'Facade gom quy trình phối hợp và hoàn tác kho khi thanh toán lỗi vào một điểm truy cập gọn nhẹ cho controller.',
      en: 'Facade encapsulates multi-subsystem orchestration and compensating rollback behind a single clean method.',
    },
  },
];
