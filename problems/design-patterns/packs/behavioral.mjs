export const behavioralPacks = [
  {
    slug: '10-strategy-dynamic-pricing',
    title: 'Strategy: Động cơ tính giá linh hoạt',
    difficulty: 'easy',
    tags: ['design-pattern', 'behavioral', 'strategy', 'ocp'],
    statement: {
      vi: '`CartPricer` hiện đang dùng `switch`/`if-else` theo chuỗi `tier` (`"regular"`, `"bulk"`, `"vip"`). Hãy tái cấu trúc theo **Strategy**:\n- `PricingStrategy`: `calculate(unitCents, qty)` trả về tổng tiền nguyên (integer cents).\n- `RegularPricing`: `unitCents * qty`.\n- `BulkDiscountPricing`: giảm 15% (`* 85 / 100`) khi `qty >= 10`, ngược lại `unitCents * qty`.\n- `VipTierPricing`: giảm 20% (`* 80 / 100`).\n- `CartPricer` đóng gói strategy hiện tại, hỗ trợ `setStrategy(s)` tại runtime và `checkoutTotal(unitCents, qty)`.',
      en: 'Refactor `CartPricer` to **Strategy**: `PricingStrategy` (`calculate(unitCents, qty)`), `RegularPricing`, `BulkDiscountPricing`, `VipTierPricing`, and `CartPricer` supporting runtime `setStrategy()`.',
    },
    samples: [{ input: { tier: 'vip', unitCents: 1000, qty: 2 }, expected: 1600 }],
    testcases: [
      { id: 'case-01', input: { tier: 'vip', unitCents: 1000, qty: 2 }, expected: 1600, hidden: false },
      { id: 'case-02', input: { tier: 'bulk', unitCents: 100, qty: 10 }, expected: 850, hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'strategy-dynamic-pricing',
      patternName: 'Strategy',
      patternFamily: 'behavioral',
      antiPattern: { name: 'Hardcoded Pricing Branch', smell: 'CartPricer switches on tier string' },
      umlGraph: {
        nodes: [
          { id: 'PricingStrategy', label: 'PricingStrategy', stereotype: 'interface' },
          { id: 'RegularPricing', label: 'RegularPricing' },
          { id: 'BulkDiscountPricing', label: 'BulkDiscountPricing' },
          { id: 'VipTierPricing', label: 'VipTierPricing' },
          { id: 'CartPricer', label: 'CartPricer' },
        ],
        edges: [
          { from: 'RegularPricing', to: 'PricingStrategy', kind: 'implements' },
          { from: 'BulkDiscountPricing', to: 'PricingStrategy', kind: 'implements' },
          { from: 'VipTierPricing', to: 'PricingStrategy', kind: 'implements' },
          { from: 'CartPricer', to: 'PricingStrategy', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'CartPricer', message: 'setStrategy(newStrategy)' },
        { step: 2, from: 'Client', to: 'CartPricer', message: 'checkoutTotal(unitCents, qty)' },
        { step: 3, from: 'CartPricer', to: 'PricingStrategy', message: 'calculate(unitCents, qty)' },
      ],
      tradeoffs: {
        pros: ['Swaps pricing algorithms at runtime without modifying CartPricer', 'Each pricing policy is independently testable'],
        cons: ['Clients must select or inject the desired strategy'],
        whenToUse: 'When a class needs interchangeable algorithms selected or swapped at runtime.',
      },
      structuralRules: [
        {
          id: 'declare-strategy-types',
          kind: 'require_declarations',
          abstractOrInterface: ['PricingStrategy'],
          classes: ['PricingStrategy', 'RegularPricing', 'BulkDiscountPricing', 'VipTierPricing', 'CartPricer'],
          methods: [
            { name: 'calculate', owner: 'PricingStrategy' },
            { name: 'setStrategy', owner: 'CartPricer' },
            { name: 'checkoutTotal', owner: 'CartPricer' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-tier-switch', kind: 'forbid_type_dispatch', targets: ['CartPricer'] },
        {
          id: 'pricer-decoupled-from-concrete-strategies',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['CartPricer'],
          forbiddenConcretes: ['RegularPricing', 'BulkDiscountPricing', 'VipTierPricing'],
        },
        {
          id: 'pricer-delegates-to-strategy',
          kind: 'require_delegation',
          fromClasses: ['CartPricer'],
          collaboratorTypes: ['PricingStrategy'],
          delegatedMethods: ['calculate'],
          minSubclasses: [{ base: 'PricingStrategy', count: 3 }],
        },
        {
          id: 'encapsulate-pricer',
          kind: 'require_encapsulation',
          classesToCheck: ['CartPricer'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Regular, Bulk, and VIP pricing strategies compute exact integer totals.',
          totalCount: 4,
          driver: {
            cpp: {
              body: `
CartPricer p(std::make_shared<RegularPricing>());
assertEq(p.checkoutTotal(1000, 2), 2000);
p.setStrategy(std::make_shared<BulkDiscountPricing>());
assertEq(p.checkoutTotal(100, 5), 500);
assertEq(p.checkoutTotal(100, 10), 850);
p.setStrategy(std::make_shared<VipTierPricing>());
assertEq(p.checkoutTotal(1000, 2), 1600);
`,
            },
            python: `
p = sub.CartPricer(sub.RegularPricing())
assertEq(p.checkoutTotal(1000, 2), 2000)
p.setStrategy(sub.BulkDiscountPricing())
assertEq(p.checkoutTotal(100, 5), 500)
assertEq(p.checkoutTotal(100, 10), 850)
p.setStrategy(sub.VipTierPricing())
assertEq(p.checkoutTotal(1000, 2), 1600)
`,
            java: {
              body: `
CartPricer p = new CartPricer(new RegularPricing());
assertEq.accept(p.checkoutTotal(1000, 2), 2000);
p.setStrategy(new BulkDiscountPricing());
assertEq.accept(p.checkoutTotal(100, 5), 500);
assertEq.accept(p.checkoutTotal(100, 10), 850);
p.setStrategy(new VipTierPricing());
assertEq.accept(p.checkoutTotal(1000, 2), 1600);
`,
            },
            javascript: `
const p = new sub.CartPricer(new sub.RegularPricing());
assertEq(p.checkoutTotal(1000, 2), 2000);
p.setStrategy(new sub.BulkDiscountPricing());
assertEq(p.checkoutTotal(100, 5), 500);
assertEq(p.checkoutTotal(100, 10), 850);
p.setStrategy(new sub.VipTierPricing());
assertEq(p.checkoutTotal(1000, 2), 1600);
`,
          },
        },
        phaseB: {
          title: 'Phase B: Dynamic Runtime Swap Invariant',
          description: 'Swapping strategy on the same CartPricer instance updates quotes immediately.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
CartPricer p(std::make_shared<VipTierPricing>());
int vip = p.checkoutTotal(500, 4);
p.setStrategy(std::make_shared<RegularPricing>());
int reg = p.checkoutTotal(500, 4);
assertEq(vip, 1600);
assertEq(reg, 2000);
`,
            },
            python: `
p = sub.CartPricer(sub.VipTierPricing())
vip = p.checkoutTotal(500, 4)
p.setStrategy(sub.RegularPricing())
reg = p.checkoutTotal(500, 4)
assertEq(vip, 1600)
assertEq(reg, 2000)
`,
            java: {
              body: `
CartPricer p = new CartPricer(new VipTierPricing());
int vip = p.checkoutTotal(500, 4);
p.setStrategy(new RegularPricing());
int reg = p.checkoutTotal(500, 4);
assertEq.accept(vip, 1600);
assertEq.accept(reg, 2000);
`,
            },
            javascript: `
const p = new sub.CartPricer(new sub.VipTierPricing());
const vip = p.checkoutTotal(500, 4);
p.setStrategy(new sub.RegularPricing());
const reg = p.checkoutTotal(500, 4);
assertEq(vip, 1600);
assertEq(reg, 2000);
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP FlashSaleStrategy Probe',
          description: 'Plugs a brand-new FlashSaleStrategy into CartPricer.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class FlashSaleStrategy : public PricingStrategy {
public:
    int calculate(int unitCents, int qty) const override { return (unitCents * qty) / 2; }
};
`,
              body: `
CartPricer p(std::make_shared<FlashSaleStrategy>());
assertEq(p.checkoutTotal(400, 3), 600);
assertEq(p.checkoutTotal(100, 1), 50);
`,
            },
            python: `
class FlashSaleStrategy(sub.PricingStrategy):
    def calculate(self, unitCents, qty): return (unitCents * qty) // 2

p = sub.CartPricer(FlashSaleStrategy())
assertEq(p.checkoutTotal(400, 3), 600)
assertEq(p.checkoutTotal(100, 1), 50)
`,
            java: {
              decl: `
    static class FlashSaleStrategy implements PricingStrategy {
        public int calculate(int unitCents, int qty) { return (unitCents * qty) / 2; }
    }
`,
              body: `
CartPricer p = new CartPricer(new FlashSaleStrategy());
assertEq.accept(p.checkoutTotal(400, 3), 600);
assertEq.accept(p.checkoutTotal(100, 1), 50);
`,
            },
            javascript: `
class FlashSaleStrategy extends sub.PricingStrategy {
    calculate(unitCents, qty) { return Math.floor((unitCents * qty) / 2); }
}
const p = new sub.CartPricer(new FlashSaleStrategy());
assertEq(p.checkoutTotal(400, 3), 600);
assertEq(p.checkoutTotal(100, 1), 50);
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class CartPricer {
public:
    int checkoutTotal(const std::string& tier, int unitCents, int qty) {
        if (tier == "vip") return (unitCents * qty * 80) / 100;
        else if (tier == "bulk" && qty >= 10) return (unitCents * qty * 85) / 100;
        return unitCents * qty;
    }
};
`,
      python: `class CartPricer:
    def checkoutTotal(self, tier, unitCents, qty):
        if tier == "vip": return (unitCents * qty * 80) // 100
        elif tier == "bulk" and qty >= 10: return (unitCents * qty * 85) // 100
        return unitCents * qty
`,
      java: `class CartPricer {
    public int checkoutTotal(String tier, int unitCents, int qty) {
        if ("vip".equals(tier)) return (unitCents * qty * 80) / 100;
        else if ("bulk".equals(tier) && qty >= 10) return (unitCents * qty * 85) / 100;
        return unitCents * qty;
    }
}
`,
      javascript: `'use strict';
class CartPricer {
    checkoutTotal(tier, unitCents, qty) {
        if (tier === 'vip') return Math.floor((unitCents * qty * 80) / 100);
        else if (tier === 'bulk' && qty >= 10) return Math.floor((unitCents * qty * 85) / 100);
        return unitCents * qty;
    }
}
module.exports = { CartPricer };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>

class PricingStrategy {
public:
    virtual ~PricingStrategy() = default;
    virtual int calculate(int unitCents, int qty) const = 0;
};

class RegularPricing : public PricingStrategy {
public:
    int calculate(int unitCents, int qty) const override { return unitCents * qty; }
};

class BulkDiscountPricing : public PricingStrategy {
public:
    int calculate(int unitCents, int qty) const override {
        return qty >= 10 ? (unitCents * qty * 85) / 100 : unitCents * qty;
    }
};

class VipTierPricing : public PricingStrategy {
public:
    int calculate(int unitCents, int qty) const override { return (unitCents * qty * 80) / 100; }
};

class CartPricer {
    std::shared_ptr<PricingStrategy> strategy_;
public:
    explicit CartPricer(std::shared_ptr<PricingStrategy> strategy) : strategy_(std::move(strategy)) {}
    void setStrategy(std::shared_ptr<PricingStrategy> strategy) { strategy_ = std::move(strategy); }
    int checkoutTotal(int unitCents, int qty) const { return strategy_->calculate(unitCents, qty); }
};
`,
      python: `from abc import ABC, abstractmethod

class PricingStrategy(ABC):
    @abstractmethod
    def calculate(self, unitCents, qty): raise NotImplementedError

class RegularPricing(PricingStrategy):
    def calculate(self, unitCents, qty): return unitCents * qty

class BulkDiscountPricing(PricingStrategy):
    def calculate(self, unitCents, qty):
        return (unitCents * qty * 85) // 100 if qty >= 10 else unitCents * qty

class VipTierPricing(PricingStrategy):
    def calculate(self, unitCents, qty): return (unitCents * qty * 80) // 100

class CartPricer:
    def __init__(self, strategy):
        self._strategy = strategy

    def setStrategy(self, strategy):
        self._strategy = strategy

    def checkoutTotal(self, unitCents, qty):
        return self._strategy.calculate(unitCents, qty)
`,
      java: `interface PricingStrategy {
    int calculate(int unitCents, int qty);
}

class RegularPricing implements PricingStrategy {
    public int calculate(int unitCents, int qty) { return unitCents * qty; }
}

class BulkDiscountPricing implements PricingStrategy {
    public int calculate(int unitCents, int qty) {
        return qty >= 10 ? (unitCents * qty * 85) / 100 : unitCents * qty;
    }
}

class VipTierPricing implements PricingStrategy {
    public int calculate(int unitCents, int qty) { return (unitCents * qty * 80) / 100; }
}

class CartPricer {
    private PricingStrategy strategy;
    public CartPricer(PricingStrategy strategy) { this.strategy = strategy; }
    public void setStrategy(PricingStrategy strategy) { this.strategy = strategy; }
    public int checkoutTotal(int unitCents, int qty) { return strategy.calculate(unitCents, qty); }
}
`,
      javascript: `'use strict';
class PricingStrategy {
    calculate() { throw new Error('Abstract'); }
}
class RegularPricing extends PricingStrategy {
    calculate(unitCents, qty) { return unitCents * qty; }
}
class BulkDiscountPricing extends PricingStrategy {
    calculate(unitCents, qty) {
        return qty >= 10 ? Math.floor((unitCents * qty * 85) / 100) : unitCents * qty;
    }
}
class VipTierPricing extends PricingStrategy {
    calculate(unitCents, qty) { return Math.floor((unitCents * qty * 80) / 100); }
}
class CartPricer {
    constructor(strategy) { this._strategy = strategy; }
    setStrategy(strategy) { this._strategy = strategy; }
    checkoutTotal(unitCents, qty) { return this._strategy.calculate(unitCents, qty); }
}
module.exports = { PricingStrategy, RegularPricing, BulkDiscountPricing, VipTierPricing, CartPricer };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: CartPricer checks concrete type via dynamic_cast/if-else
        `#include <memory>
class PricingStrategy { public: virtual ~PricingStrategy() = default; virtual int calculate(int, int) const = 0; };
class RegularPricing : public PricingStrategy { public: int calculate(int u, int q) const override { return u * q; } };
class BulkDiscountPricing : public PricingStrategy { public: int calculate(int u, int q) const override { return u * q; } };
class VipTierPricing : public PricingStrategy { public: int calculate(int u, int q) const override { return (u * q * 80) / 100; } };
class CartPricer {
    std::shared_ptr<PricingStrategy> s_;
public:
    explicit CartPricer(std::shared_ptr<PricingStrategy> s) : s_(std::move(s)) {}
    void setStrategy(std::shared_ptr<PricingStrategy> s) { s_ = std::move(s); }
    int checkoutTotal(int u, int q) const {
        if (dynamic_cast<VipTierPricing*>(s_.get())) return (u * q * 80) / 100;
        else if (dynamic_cast<BulkDiscountPricing*>(s_.get())) return (u * q * 85) / 100;
        return s_->calculate(u, q);
    }
};
`,
        // Mutant 2: setStrategy is a no-op (ignores runtime swap, fails Phase B)
        `#include <memory>
class PricingStrategy { public: virtual ~PricingStrategy() = default; virtual int calculate(int, int) const = 0; };
class RegularPricing : public PricingStrategy { public: int calculate(int u, int q) const override { return u * q; } };
class BulkDiscountPricing : public PricingStrategy { public: int calculate(int u, int q) const override { return q >= 10 ? (u * q * 85) / 100 : u * q; } };
class VipTierPricing : public PricingStrategy { public: int calculate(int u, int q) const override { return (u * q * 80) / 100; } };
class CartPricer {
    std::shared_ptr<PricingStrategy> s_;
public:
    explicit CartPricer(std::shared_ptr<PricingStrategy> s) : s_(std::move(s)) {}
    void setStrategy(std::shared_ptr<PricingStrategy>) {}
    int checkoutTotal(int u, int q) const { return s_->calculate(u, q); }
};
`,
      ],
      python: [
        `from abc import ABC
class PricingStrategy(ABC):
    def calculate(self, u, q): raise NotImplementedError
class RegularPricing(PricingStrategy):
    def calculate(self, u, q): return u * q
class BulkDiscountPricing(PricingStrategy):
    def calculate(self, u, q): return u * q
class VipTierPricing(PricingStrategy):
    def calculate(self, u, q): return (u * q * 80) // 100
class CartPricer:
    def __init__(self, s): self._s = s
    def setStrategy(self, s): self._s = s
    def checkoutTotal(self, u, q):
        if isinstance(self._s, VipTierPricing): return (u * q * 80) // 100
        elif isinstance(self._s, BulkDiscountPricing): return (u * q * 85) // 100
        return self._s.calculate(u, q)
`,
        `from abc import ABC, abstractmethod
class PricingStrategy(ABC):
    @abstractmethod
    def calculate(self, u, q): raise NotImplementedError
class RegularPricing(PricingStrategy):
    def calculate(self, u, q): return u * q
class BulkDiscountPricing(PricingStrategy):
    def calculate(self, u, q): return (u * q * 85) // 100 if q >= 10 else u * q
class VipTierPricing(PricingStrategy):
    def calculate(self, u, q): return (u * q * 80) // 100
class CartPricer:
    def __init__(self, s): self._s = s
    def setStrategy(self, s): pass
    def checkoutTotal(self, u, q): return self._s.calculate(u, q)
`,
      ],
      java: [
        `interface PricingStrategy { int calculate(int u, int q); }
class RegularPricing implements PricingStrategy { public int calculate(int u, int q) { return u * q; } }
class BulkDiscountPricing implements PricingStrategy { public int calculate(int u, int q) { return u * q; } }
class VipTierPricing implements PricingStrategy { public int calculate(int u, int q) { return (u * q * 80) / 100; } }
class CartPricer {
    private PricingStrategy s;
    public CartPricer(PricingStrategy s) { this.s = s; }
    public void setStrategy(PricingStrategy s) { this.s = s; }
    public int checkoutTotal(int u, int q) {
        if (s instanceof VipTierPricing) return (u * q * 80) / 100;
        else if (s instanceof BulkDiscountPricing) return (u * q * 85) / 100;
        return s.calculate(u, q);
    }
}
`,
        `interface PricingStrategy { int calculate(int u, int q); }
class RegularPricing implements PricingStrategy { public int calculate(int u, int q) { return u * q; } }
class BulkDiscountPricing implements PricingStrategy { public int calculate(int u, int q) { return q >= 10 ? (u * q * 85) / 100 : u * q; } }
class VipTierPricing implements PricingStrategy { public int calculate(int u, int q) { return (u * q * 80) / 100; } }
class CartPricer {
    private PricingStrategy s;
    public CartPricer(PricingStrategy s) { this.s = s; }
    public void setStrategy(PricingStrategy s) {}
    public int checkoutTotal(int u, int q) { return s.calculate(u, q); }
}
`,
      ],
      javascript: [
        `'use strict';
class PricingStrategy { calculate() {} }
class RegularPricing extends PricingStrategy { calculate(u, q) { return u * q; } }
class BulkDiscountPricing extends PricingStrategy { calculate(u, q) { return u * q; } }
class VipTierPricing extends PricingStrategy { calculate(u, q) { return Math.floor((u * q * 80) / 100); } }
class CartPricer {
    constructor(s) { this._s = s; }
    setStrategy(s) { this._s = s; }
    checkoutTotal(u, q) {
        if (this._s instanceof VipTierPricing) return Math.floor((u * q * 80) / 100);
        else if (this._s instanceof BulkDiscountPricing) return Math.floor((u * q * 85) / 100);
        return this._s.calculate(u, q);
    }
}
module.exports = { PricingStrategy, RegularPricing, BulkDiscountPricing, VipTierPricing, CartPricer };
`,
        `'use strict';
class PricingStrategy { calculate() { throw new Error('Abstract'); } }
class RegularPricing extends PricingStrategy { calculate(u, q) { return u * q; } }
class BulkDiscountPricing extends PricingStrategy { calculate(u, q) { return q >= 10 ? Math.floor((u * q * 85) / 100) : u * q; } }
class VipTierPricing extends PricingStrategy { calculate(u, q) { return Math.floor((u * q * 80) / 100); } }
class CartPricer {
    constructor(s) { this._s = s; }
    setStrategy() {}
    checkoutTotal(u, q) { return this._s.calculate(u, q); }
}
module.exports = { PricingStrategy, RegularPricing, BulkDiscountPricing, VipTierPricing, CartPricer };
`,
      ],
    },
    editorial: {
      vi: 'Strategy đóng gói từng công thức tính giá trong các lớp tách biệt và cho phép `CartPricer` thay đổi hành vi động qua composition.',
      en: 'Strategy encapsulates pricing policies behind `PricingStrategy`, enabling runtime swaps without branching inside `CartPricer`.',
    },
  },

  {
    slug: '11-observer-market-ticker',
    title: 'Observer: Bảng giá thị trường an toàn khi hủy đăng ký giữa sự kiện',
    difficulty: 'medium',
    tags: ['design-pattern', 'behavioral', 'observer', 'snapshot-emit'],
    statement: {
      vi: '`MarketTicker` hiện giữ tham chiếu cứng tới `AlertDisplay` và `AuditLogObserver`, đồng thời gặp lỗi bỏ sót observer kế tiếp nếu một observer gọi `unsubscribe(self)` ngay trong lúc `publish()` đang chạy.\n\n**Yêu cầu:**\n- Interface `PriceObserver`: `onPriceUpdate(symbol, price)`.\n- `MarketTicker`: `subscribe(obs)` (chống đăng ký trùng), `unsubscribe(obs)`, `publish(symbol, price)` duyệt bản sao snapshot danh sách để nếu một observer tự hủy đăng ký giữa vòng lặp thì observer tiếp theo trong cùng đợt `publish()` KHÔNG bị bỏ sót.\n- `AlertDisplay` và `AuditLogObserver` lưu/xuất log thông báo.',
      en: 'Refactor `MarketTicker` to **Observer**: `PriceObserver` (`onPriceUpdate(symbol, price)`), `MarketTicker` (`subscribe`, `unsubscribe`, snapshot-safe `publish`), `AlertDisplay`, and `AuditLogObserver`.',
    },
    samples: [{ input: { symbol: 'BTC', price: 90000 }, expected: ['ALERT:BTC=90000', 'AUDIT:BTC=90000'] }],
    testcases: [
      { id: 'case-01', input: { symbol: 'BTC', price: 90000 }, expected: ['ALERT:BTC=90000', 'AUDIT:BTC=90000'], hidden: false },
      { id: 'case-02', input: { midEmitUnsubscribe: true }, expected: 'NO_SKIP_ON_SECOND_OBSERVER', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'observer-market-ticker',
      patternName: 'Observer',
      patternFamily: 'behavioral',
      antiPattern: { name: 'Tightly Coupled Concrete Listeners & Unsafe Iteration', smell: 'Ticker checks listener type or mutates live collection mid-iteration' },
      umlGraph: {
        nodes: [
          { id: 'PriceObserver', label: 'PriceObserver', stereotype: 'interface' },
          { id: 'MarketTicker', label: 'MarketTicker' },
          { id: 'AlertDisplay', label: 'AlertDisplay' },
          { id: 'AuditLogObserver', label: 'AuditLogObserver' },
        ],
        edges: [
          { from: 'AlertDisplay', to: 'PriceObserver', kind: 'implements' },
          { from: 'AuditLogObserver', to: 'PriceObserver', kind: 'implements' },
          { from: 'MarketTicker', to: 'PriceObserver', kind: 'owns' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'MarketTicker', message: 'subscribe(observer)' },
        { step: 2, from: 'MarketTicker', to: 'PriceObserver', message: 'onPriceUpdate(symbol, price) over snapshot' },
      ],
      tradeoffs: {
        pros: ['Decouples publisher from subscriber types', 'Snapshot iteration prevents missed notifications during mid-emit unsubscribe'],
        cons: ['Snapshot copy adds O(N) overhead per publish'],
        whenToUse: 'When multiple independent listeners react to state changes and may subscribe/unsubscribe dynamically.',
      },
      structuralRules: [
        {
          id: 'declare-observer-types',
          kind: 'require_declarations',
          abstractOrInterface: ['PriceObserver'],
          classes: ['PriceObserver', 'MarketTicker', 'AlertDisplay', 'AuditLogObserver'],
          methods: [
            { name: 'onPriceUpdate', owner: 'PriceObserver' },
            { name: 'subscribe', owner: 'MarketTicker' },
            { name: 'unsubscribe', owner: 'MarketTicker' },
            { name: 'publish', owner: 'MarketTicker' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-observer-type-switch', kind: 'forbid_type_dispatch', targets: ['MarketTicker'] },
        {
          id: 'ticker-decoupled-from-concrete-observers',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['MarketTicker'],
          forbiddenConcretes: ['AlertDisplay', 'AuditLogObserver'],
        },
        {
          id: 'ticker-delegates-to-observers',
          kind: 'require_delegation',
          fromClasses: ['MarketTicker'],
          collaboratorTypes: ['PriceObserver'],
          delegatedMethods: ['onPriceUpdate'],
          minSubclasses: [{ base: 'PriceObserver', count: 2 }],
        },
        {
          id: 'encapsulate-ticker',
          kind: 'require_encapsulation',
          classesToCheck: ['MarketTicker'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity & Deduplication',
          description: 'Observers receive updates in order and duplicate subscriptions notify only once.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
MarketTicker ticker;
auto alert = std::make_shared<AlertDisplay>();
auto audit = std::make_shared<AuditLogObserver>();
ticker.subscribe(alert);
ticker.subscribe(alert);
ticker.subscribe(audit);
ticker.publish("BTC", 90000);
assertEq(alert->logs().size(), size_t(1));
assertEq(audit->logs()[0], std::string("AUDIT:BTC=90000"));
`,
            },
            python: `
ticker = sub.MarketTicker()
alert = sub.AlertDisplay()
audit = sub.AuditLogObserver()
ticker.subscribe(alert)
ticker.subscribe(alert)
ticker.subscribe(audit)
ticker.publish("BTC", 90000)
assertEq(len(alert.logs()), 1)
assertEq(audit.logs()[0], "AUDIT:BTC=90000")
`,
            java: {
              body: `
MarketTicker ticker = new MarketTicker();
AlertDisplay alert = new AlertDisplay();
AuditLogObserver audit = new AuditLogObserver();
ticker.subscribe(alert);
ticker.subscribe(alert);
ticker.subscribe(audit);
ticker.publish("BTC", 90000);
assertEq.accept(alert.logs().size(), 1);
assertEq.accept(audit.logs().get(0), "AUDIT:BTC=90000");
`,
            },
            javascript: `
const ticker = new sub.MarketTicker();
const alert = new sub.AlertDisplay();
const audit = new sub.AuditLogObserver();
ticker.subscribe(alert);
ticker.subscribe(alert);
ticker.subscribe(audit);
ticker.publish('BTC', 90000);
assertEq(alert.logs().length, 1);
assertEq(audit.logs()[0], 'AUDIT:BTC=90000');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Mid-Emit Unsubscribe Invariant',
          description: 'Unsubscribing during publish does not skip the next observer and blocks future events.',
          totalCount: 3,
          driver: {
            cpp: {
              decl: `
class OneShotObserver : public PriceObserver, public std::enable_shared_from_this<OneShotObserver> {
    MarketTicker& ticker_;
public:
    int hits = 0;
    explicit OneShotObserver(MarketTicker& t) : ticker_(t) {}
    void onPriceUpdate(const std::string&, int) override {
        hits++;
        ticker_.unsubscribe(shared_from_this());
    }
};
`,
              body: `
MarketTicker ticker;
auto one = std::make_shared<OneShotObserver>(ticker);
auto audit = std::make_shared<AuditLogObserver>();
ticker.subscribe(one);
ticker.subscribe(audit);
ticker.publish("ETH", 3000);
ticker.publish("ETH", 3100);
assertEq(one->hits, 1);
assertEq(audit->logs().size(), size_t(2));
assertEq(audit->logs()[0], std::string("AUDIT:ETH=3000"));
`,
            },
            python: `
class OneShotObserver(sub.PriceObserver):
    def __init__(self, ticker):
        self._ticker = ticker
        self.hits = 0
    def onPriceUpdate(self, symbol, price):
        self.hits += 1
        self._ticker.unsubscribe(self)

ticker = sub.MarketTicker()
one = OneShotObserver(ticker)
audit = sub.AuditLogObserver()
ticker.subscribe(one)
ticker.subscribe(audit)
ticker.publish("ETH", 3000)
ticker.publish("ETH", 3100)
assertEq(one.hits, 1)
assertEq(len(audit.logs()), 2)
assertEq(audit.logs()[0], "AUDIT:ETH=3000")
`,
            java: {
              decl: `
    static class OneShotObserver implements PriceObserver {
        private final MarketTicker ticker;
        int hits = 0;
        OneShotObserver(MarketTicker ticker) { this.ticker = ticker; }
        public void onPriceUpdate(String symbol, int price) {
            hits++;
            ticker.unsubscribe(this);
        }
    }
`,
              body: `
MarketTicker ticker = new MarketTicker();
OneShotObserver one = new OneShotObserver(ticker);
AuditLogObserver audit = new AuditLogObserver();
ticker.subscribe(one);
ticker.subscribe(audit);
ticker.publish("ETH", 3000);
ticker.publish("ETH", 3100);
assertEq.accept(one.hits, 1);
assertEq.accept(audit.logs().size(), 2);
assertEq.accept(audit.logs().get(0), "AUDIT:ETH=3000");
`,
            },
            javascript: `
class OneShotObserver extends sub.PriceObserver {
    constructor(ticker) { super(); this._ticker = ticker; this.hits = 0; }
    onPriceUpdate() { this.hits++; this._ticker.unsubscribe(this); }
}
const ticker = new sub.MarketTicker();
const one = new OneShotObserver(ticker);
const audit = new sub.AuditLogObserver();
ticker.subscribe(one);
ticker.subscribe(audit);
ticker.publish('ETH', 3000);
ticker.publish('ETH', 3100);
assertEq(one.hits, 1);
assertEq(audit.logs().length, 2);
assertEq(audit.logs()[0], 'AUDIT:ETH=3000');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP SpyObserver Probe',
          description: 'Subscribes a brand-new SpyObserver into MarketTicker.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class SpyObserver : public PriceObserver {
public:
    std::vector<std::string> seen;
    void onPriceUpdate(const std::string& symbol, int price) override {
        seen.push_back(symbol + "@" + std::to_string(price));
    }
};
`,
              body: `
MarketTicker ticker;
auto spy = std::make_shared<SpyObserver>();
ticker.subscribe(spy);
ticker.publish("SOL", 200);
ticker.unsubscribe(spy);
ticker.publish("SOL", 210);
assertEq(spy->seen.size(), size_t(1));
assertEq(spy->seen[0], std::string("SOL@200"));
`,
            },
            python: `
class SpyObserver(sub.PriceObserver):
    def __init__(self): self.seen = []
    def onPriceUpdate(self, symbol, price): self.seen.append(f"{symbol}@{price}")

ticker = sub.MarketTicker()
spy = SpyObserver()
ticker.subscribe(spy)
ticker.publish("SOL", 200)
ticker.unsubscribe(spy)
ticker.publish("SOL", 210)
assertEq(len(spy.seen), 1)
assertEq(spy.seen[0], "SOL@200")
`,
            java: {
              decl: `
    static class SpyObserver implements PriceObserver {
        List<String> seen = new ArrayList<>();
        public void onPriceUpdate(String symbol, int price) { seen.add(symbol + "@" + price); }
    }
`,
              body: `
MarketTicker ticker = new MarketTicker();
SpyObserver spy = new SpyObserver();
ticker.subscribe(spy);
ticker.publish("SOL", 200);
ticker.unsubscribe(spy);
ticker.publish("SOL", 210);
assertEq.accept(spy.seen.size(), 1);
assertEq.accept(spy.seen.get(0), "SOL@200");
`,
            },
            javascript: `
class SpyObserver extends sub.PriceObserver {
    constructor() { super(); this.seen = []; }
    onPriceUpdate(symbol, price) { this.seen.push(\`\${symbol}@\${price}\`); }
}
const ticker = new sub.MarketTicker();
const spy = new SpyObserver();
ticker.subscribe(spy);
ticker.publish('SOL', 200);
ticker.unsubscribe(spy);
ticker.publish('SOL', 210);
assertEq(spy.seen.length, 1);
assertEq(spy.seen[0], 'SOL@200');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
#include <vector>
class AlertDisplay { public: std::vector<std::string> l; void notify(const std::string& s) { l.push_back(s); } };
class MarketTicker {
    AlertDisplay alert;
public:
    void publish(const std::string& sym, int p) { alert.notify("ALERT:" + sym + "=" + std::to_string(p)); }
};
`,
      python: `class AlertDisplay:
    def __init__(self): self.l = []
    def notify(self, s): self.l.append(s)
class MarketTicker:
    def __init__(self): self.alert = AlertDisplay()
    def publish(self, sym, p): self.alert.notify(f"ALERT:{sym}={p}")
`,
      java: `import java.util.*;
class AlertDisplay { List<String> l = new ArrayList<>(); void notify(String s) { l.add(s); } }
class MarketTicker {
    AlertDisplay alert = new AlertDisplay();
    void publish(String sym, int p) { alert.notify("ALERT:" + sym + "=" + p); }
}
`,
      javascript: `'use strict';
class AlertDisplay { constructor() { this.l = []; } notify(s) { this.l.push(s); } }
class MarketTicker {
    constructor() { this.alert = new AlertDisplay(); }
    publish(sym, p) { this.alert.notify(\`ALERT:\${sym}=\${p}\`); }
}
module.exports = { AlertDisplay, MarketTicker };
`,
    },
    referenceSolutions: {
      cpp: `#include <algorithm>
#include <memory>
#include <string>
#include <vector>

class PriceObserver {
public:
    virtual ~PriceObserver() = default;
    virtual void onPriceUpdate(const std::string& symbol, int price) = 0;
};

class AlertDisplay : public PriceObserver {
    std::vector<std::string> logs_;
public:
    void onPriceUpdate(const std::string& symbol, int price) override {
        logs_.push_back("ALERT:" + symbol + "=" + std::to_string(price));
    }
    const std::vector<std::string>& logs() const { return logs_; }
};

class AuditLogObserver : public PriceObserver {
    std::vector<std::string> logs_;
public:
    void onPriceUpdate(const std::string& symbol, int price) override {
        logs_.push_back("AUDIT:" + symbol + "=" + std::to_string(price));
    }
    const std::vector<std::string>& logs() const { return logs_; }
};

class MarketTicker {
    std::vector<std::shared_ptr<PriceObserver>> observers_;
public:
    void subscribe(const std::shared_ptr<PriceObserver>& obs) {
        if (std::find(observers_.begin(), observers_.end(), obs) == observers_.end()) {
            observers_.push_back(obs);
        }
    }
    void unsubscribe(const std::shared_ptr<PriceObserver>& obs) {
        observers_.erase(std::remove(observers_.begin(), observers_.end(), obs), observers_.end());
    }
    void publish(const std::string& symbol, int price) {
        auto snapshot = observers_;
        for (const auto& obs : snapshot) {
            obs->onPriceUpdate(symbol, price);
        }
    }
};
`,
      python: `from abc import ABC, abstractmethod

class PriceObserver(ABC):
    @abstractmethod
    def onPriceUpdate(self, symbol, price): raise NotImplementedError

class AlertDisplay(PriceObserver):
    def __init__(self): self._logs = []
    def onPriceUpdate(self, symbol, price): self._logs.append(f"ALERT:{symbol}={price}")
    def logs(self): return list(self._logs)

class AuditLogObserver(PriceObserver):
    def __init__(self): self._logs = []
    def onPriceUpdate(self, symbol, price): self._logs.append(f"AUDIT:{symbol}={price}")
    def logs(self): return list(self._logs)

class MarketTicker:
    def __init__(self):
        self._observers = []

    def subscribe(self, obs):
        if obs not in self._observers:
            self._observers.append(obs)

    def unsubscribe(self, obs):
        self._observers = [o for o in self._observers if o is not obs]

    def publish(self, symbol, price):
        for obs in list(self._observers):
            obs.onPriceUpdate(symbol, price)
`,
      java: `import java.util.*;

interface PriceObserver {
    void onPriceUpdate(String symbol, int price);
}

class AlertDisplay implements PriceObserver {
    private final List<String> logs = new ArrayList<>();
    public void onPriceUpdate(String symbol, int price) { logs.add("ALERT:" + symbol + "=" + price); }
    public List<String> logs() { return logs; }
}

class AuditLogObserver implements PriceObserver {
    private final List<String> logs = new ArrayList<>();
    public void onPriceUpdate(String symbol, int price) { logs.add("AUDIT:" + symbol + "=" + price); }
    public List<String> logs() { return logs; }
}

class MarketTicker {
    private final List<PriceObserver> observers = new ArrayList<>();
    public void subscribe(PriceObserver obs) {
        if (!observers.contains(obs)) observers.add(obs);
    }
    public void unsubscribe(PriceObserver obs) { observers.remove(obs); }
    public void publish(String symbol, int price) {
        for (PriceObserver obs : new ArrayList<>(observers)) {
            obs.onPriceUpdate(symbol, price);
        }
    }
}
`,
      javascript: `'use strict';
class PriceObserver {
    onPriceUpdate() { throw new Error('Abstract'); }
}
class AlertDisplay extends PriceObserver {
    constructor() { super(); this._logs = []; }
    onPriceUpdate(symbol, price) { this._logs.push(\`ALERT:\${symbol}=\${price}\`); }
    logs() { return [...this._logs]; }
}
class AuditLogObserver extends PriceObserver {
    constructor() { super(); this._logs = []; }
    onPriceUpdate(symbol, price) { this._logs.push(\`AUDIT:\${symbol}=\${price}\`); }
    logs() { return [...this._logs]; }
}
class MarketTicker {
    constructor() { this._observers = []; }
    subscribe(obs) {
        if (!this._observers.includes(obs)) this._observers.push(obs);
    }
    unsubscribe(obs) {
        this._observers = this._observers.filter((o) => o !== obs);
    }
    publish(symbol, price) {
        for (const obs of [...this._observers]) {
            obs.onPriceUpdate(symbol, price);
        }
    }
}
module.exports = { PriceObserver, AlertDisplay, AuditLogObserver, MarketTicker };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: MarketTicker tightly coupled / public observers field
        `#include <memory>
#include <string>
#include <vector>
class PriceObserver { public: virtual ~PriceObserver() = default; virtual void onPriceUpdate(const std::string&, int) = 0; };
class AlertDisplay : public PriceObserver { std::vector<std::string> l; public: void onPriceUpdate(const std::string& s, int p) override { l.push_back(s); } const std::vector<std::string>& logs() const { return l; } };
class AuditLogObserver : public PriceObserver { std::vector<std::string> l; public: void onPriceUpdate(const std::string& s, int p) override { l.push_back(s); } const std::vector<std::string>& logs() const { return l; } };
class MarketTicker {
public:
    std::vector<std::shared_ptr<PriceObserver>> observers;
    void subscribe(const std::shared_ptr<PriceObserver>& o) { observers.push_back(o); }
    void unsubscribe(const std::shared_ptr<PriceObserver>&) {}
    void publish(const std::string& s, int p) { for (auto& o : observers) o->onPriceUpdate(s, p); }
};
`,
        // Mutant 2: Iterates live vector by index without snapshot -> skips second observer on mid-emit unsubscribe!
        `#include <algorithm>
#include <memory>
#include <string>
#include <vector>
class PriceObserver { public: virtual ~PriceObserver() = default; virtual void onPriceUpdate(const std::string&, int) = 0; };
class AlertDisplay : public PriceObserver { std::vector<std::string> l; public: void onPriceUpdate(const std::string& s, int p) override { l.push_back("ALERT:" + s + "=" + std::to_string(p)); } const std::vector<std::string>& logs() const { return l; } };
class AuditLogObserver : public PriceObserver { std::vector<std::string> l; public: void onPriceUpdate(const std::string& s, int p) override { l.push_back("AUDIT:" + s + "=" + std::to_string(p)); } const std::vector<std::string>& logs() const { return l; } };
class MarketTicker {
    std::vector<std::shared_ptr<PriceObserver>> observers_;
public:
    void subscribe(const std::shared_ptr<PriceObserver>& obs) { if (std::find(observers_.begin(), observers_.end(), obs) == observers_.end()) observers_.push_back(obs); }
    void unsubscribe(const std::shared_ptr<PriceObserver>& obs) { observers_.erase(std::remove(observers_.begin(), observers_.end(), obs), observers_.end()); }
    void publish(const std::string& s, int p) {
        for (size_t i = 0; i < observers_.size(); ++i) observers_[i]->onPriceUpdate(s, p);
    }
};
`,
      ],
      python: [
        `from abc import ABC
class PriceObserver(ABC):
    def onPriceUpdate(self, s, p): raise NotImplementedError
class AlertDisplay(PriceObserver):
    def __init__(self): self._l = []
    def onPriceUpdate(self, s, p): self._l.append(s)
    def logs(self): return self._l
class AuditLogObserver(PriceObserver):
    def __init__(self): self._l = []
    def onPriceUpdate(self, s, p): self._l.append(s)
    def logs(self): return self._l
class MarketTicker:
    def __init__(self): self.observers = []
    def subscribe(self, o): self.observers.append(o)
    def unsubscribe(self, o): pass
    def publish(self, s, p):
        for o in self.observers: o.onPriceUpdate(s, p)
`,
        `from abc import ABC, abstractmethod
class PriceObserver(ABC):
    @abstractmethod
    def onPriceUpdate(self, s, p): raise NotImplementedError
class AlertDisplay(PriceObserver):
    def __init__(self): self._l = []
    def onPriceUpdate(self, s, p): self._l.append(f"ALERT:{s}={p}")
    def logs(self): return self._l
class AuditLogObserver(PriceObserver):
    def __init__(self): self._l = []
    def onPriceUpdate(self, s, p): self._l.append(f"AUDIT:{s}={p}")
    def logs(self): return self._l
class MarketTicker:
    def __init__(self): self._observers = []
    def subscribe(self, o): self._observers.append(o)
    def unsubscribe(self, o): self._observers.remove(o)
    def publish(self, s, p):
        for o in self._observers: o.onPriceUpdate(s, p)
`,
      ],
      java: [
        `import java.util.*;
interface PriceObserver { void onPriceUpdate(String s, int p); }
class AlertDisplay implements PriceObserver { List<String> l = new ArrayList<>(); public void onPriceUpdate(String s, int p) { l.add(s); } public List<String> logs() { return l; } }
class AuditLogObserver implements PriceObserver { List<String> l = new ArrayList<>(); public void onPriceUpdate(String s, int p) { l.add(s); } public List<String> logs() { return l; } }
class MarketTicker {
    public List<PriceObserver> observers = new ArrayList<>();
    public void subscribe(PriceObserver o) { observers.add(o); }
    public void unsubscribe(PriceObserver o) {}
    public void publish(String s, int p) { for (PriceObserver o : observers) o.onPriceUpdate(s, p); }
}
`,
        `import java.util.*;
interface PriceObserver { void onPriceUpdate(String s, int p); }
class AlertDisplay implements PriceObserver { List<String> l = new ArrayList<>(); public void onPriceUpdate(String s, int p) { l.add("ALERT:" + s + "=" + p); } public List<String> logs() { return l; } }
class AuditLogObserver implements PriceObserver { List<String> l = new ArrayList<>(); public void onPriceUpdate(String s, int p) { l.add("AUDIT:" + s + "=" + p); } public List<String> logs() { return l; } }
class MarketTicker {
    private final List<PriceObserver> observers = new ArrayList<>();
    public void subscribe(PriceObserver o) { if (!observers.contains(o)) observers.add(o); }
    public void unsubscribe(PriceObserver o) { observers.remove(o); }
    public void publish(String s, int p) {
        for (int i = 0; i < observers.size(); i++) observers.get(i).onPriceUpdate(s, p);
    }
}
`,
      ],
      javascript: [
        `'use strict';
class PriceObserver { onPriceUpdate() {} }
class AlertDisplay extends PriceObserver { constructor() { super(); this._l = []; } onPriceUpdate(s) { this._l.push(s); } logs() { return this._l; } }
class AuditLogObserver extends PriceObserver { constructor() { super(); this._l = []; } onPriceUpdate(s) { this._l.push(s); } logs() { return this._l; } }
class MarketTicker {
    constructor() { this.observers = []; }
    subscribe(o) { this.observers.push(o); }
    unsubscribe() {}
    publish(s, p) { for (const o of this.observers) o.onPriceUpdate(s, p); }
}
module.exports = { PriceObserver, AlertDisplay, AuditLogObserver, MarketTicker };
`,
        `'use strict';
class PriceObserver { onPriceUpdate() { throw new Error('Abstract'); } }
class AlertDisplay extends PriceObserver { constructor() { super(); this._l = []; } onPriceUpdate(s, p) { this._l.push(\`ALERT:\${s}=\${p}\`); } logs() { return this._l; } }
class AuditLogObserver extends PriceObserver { constructor() { super(); this._l = []; } onPriceUpdate(s, p) { this._l.push(\`AUDIT:\${s}=\${p}\`); } logs() { return this._l; } }
class MarketTicker {
    constructor() { this._observers = []; }
    subscribe(o) { if (!this._observers.includes(o)) this._observers.push(o); }
    unsubscribe(o) { this._observers = this._observers.filter((x) => x !== o); }
    publish(s, p) {
        this._observers = this._observers;
        for (let i = 0; i < this._observers.length; i++) {
            const o = this._observers[i];
            if (o) o.onPriceUpdate(s, p);
        }
    }
}
module.exports = { PriceObserver, AlertDisplay, AuditLogObserver, MarketTicker };
`,
      ],
    },
    editorial: {
      vi: 'Duyệt trên bản sao snapshot của danh sách observer giúp an toàn khi subscriber tự hủy đăng ký ngay trong callback `onPriceUpdate`.',
      en: 'Iterating over a snapshot copy during `publish()` prevents index shifts and skipped listeners on mid-emit `unsubscribe()`.',
    },
  },

  {
    slug: '12-command-transactional-editor',
    title: 'Command: Trình soạn thảo giao dịch với Undo/Redo',
    difficulty: 'hard',
    tags: ['design-pattern', 'behavioral', 'command', 'undo-redo'],
    statement: {
      vi: 'Bộ xử lý chỉnh sửa văn bản hiện dùng `if/else` theo chuỗi lệnh trong `CommandHistory` và không xóa redo stack khi có lệnh mới sau `undo()`.\n\n**Yêu cầu:**\n- `TextDocument`: đóng gói nội dung, `content()`, `setContent(s)`.\n- `EditorCommand` interface: `execute()`, `undo()`.\n- `AppendCommand(doc, suffix)` và `ReplaceCommand(doc, nextText)`.\n- `CommandHistory`: đóng gói undo/redo stacks; `run(cmd)` thực thi `cmd`, đẩy vào undo stack và **xóa redo stack**; `undo()`/`redo()` trả `true` nếu thực hiện được, `false` nếu stack rỗng.',
      en: 'Refactor `CommandHistory` to **Command**: encapsulated `TextDocument`, `EditorCommand` (`execute`, `undo`), `AppendCommand`, `ReplaceCommand`, and `CommandHistory` (`run`, `undo`, `redo`) clearing redo stack on new commands.',
    },
    samples: [{ input: { ops: ['append:hi', 'append:!', 'undo', 'redo'] }, expected: 'hi!' }],
    testcases: [
      { id: 'case-01', input: { ops: ['append:hi', 'append:!', 'undo', 'redo'] }, expected: 'hi!', hidden: false },
      { id: 'case-02', input: { redoClearedAfterNewRun: true }, expected: false, hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'command-transactional-editor',
      patternName: 'Command',
      patternFamily: 'behavioral',
      antiPattern: { name: 'Command Dispatch Switch & Stale Redo Stack', smell: 'History switches on op strings instead of polymorphic Command objects' },
      umlGraph: {
        nodes: [
          { id: 'TextDocument', label: 'TextDocument' },
          { id: 'EditorCommand', label: 'EditorCommand', stereotype: 'interface' },
          { id: 'AppendCommand', label: 'AppendCommand' },
          { id: 'ReplaceCommand', label: 'ReplaceCommand' },
          { id: 'CommandHistory', label: 'CommandHistory' },
        ],
        edges: [
          { from: 'AppendCommand', to: 'EditorCommand', kind: 'implements' },
          { from: 'ReplaceCommand', to: 'EditorCommand', kind: 'implements' },
          { from: 'CommandHistory', to: 'EditorCommand', kind: 'owns' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'CommandHistory', message: 'run(cmd) -> cmd.execute(); clear redoStack' },
        { step: 2, from: 'Client', to: 'CommandHistory', message: 'undo() -> cmd.undo(); push redoStack' },
        { step: 3, from: 'Client', to: 'CommandHistory', message: 'redo() -> cmd.execute(); push undoStack' },
      ],
      tradeoffs: {
        pros: ['Supports transactional undo/redo and macro queuing', 'Invoker is completely decoupled from concrete edits'],
        cons: ['Each action requires a command class'],
        whenToUse: 'When operations must be queued, logged, or undone/redone cleanly.',
      },
      structuralRules: [
        {
          id: 'declare-command-types',
          kind: 'require_declarations',
          abstractOrInterface: ['EditorCommand'],
          classes: ['TextDocument', 'EditorCommand', 'AppendCommand', 'ReplaceCommand', 'CommandHistory'],
          methods: [
            { name: 'execute', owner: 'EditorCommand' },
            { name: 'undo', owner: 'EditorCommand' },
            { name: 'run', owner: 'CommandHistory' },
            { name: 'undo', owner: 'CommandHistory' },
            { name: 'redo', owner: 'CommandHistory' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-op-switch-in-history', kind: 'forbid_type_dispatch', targets: ['CommandHistory'] },
        {
          id: 'history-decoupled-from-concrete-commands',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['CommandHistory'],
          forbiddenConcretes: ['AppendCommand', 'ReplaceCommand'],
        },
        {
          id: 'history-delegates-commands',
          kind: 'require_delegation',
          fromClasses: ['CommandHistory'],
          collaboratorTypes: ['EditorCommand'],
          delegatedMethods: ['execute', 'undo'],
          minSubclasses: [{ base: 'EditorCommand', count: 2 }],
        },
        {
          id: 'encapsulate-history-and-doc',
          kind: 'require_encapsulation',
          classesToCheck: ['CommandHistory', 'TextDocument'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Append, Replace, Undo, and Redo produce exact document states.',
          totalCount: 4,
          driver: {
            cpp: {
              body: `
auto doc = std::make_shared<TextDocument>();
CommandHistory hist;
hist.run(std::make_shared<AppendCommand>(doc, "hi"));
hist.run(std::make_shared<AppendCommand>(doc, "!"));
assertEq(doc->content(), std::string("hi!"));
check(hist.undo());
assertEq(doc->content(), std::string("hi"));
check(hist.redo());
assertEq(doc->content(), std::string("hi!"));
`,
            },
            python: `
doc = sub.TextDocument()
hist = sub.CommandHistory()
hist.run(sub.AppendCommand(doc, "hi"))
hist.run(sub.AppendCommand(doc, "!"))
assertEq(doc.content(), "hi!")
check(hist.undo())
assertEq(doc.content(), "hi")
check(hist.redo())
assertEq(doc.content(), "hi!")
`,
            java: {
              body: `
TextDocument doc = new TextDocument();
CommandHistory hist = new CommandHistory();
hist.run(new AppendCommand(doc, "hi"));
hist.run(new AppendCommand(doc, "!"));
assertEq.accept(doc.content(), "hi!");
check.accept(hist.undo());
assertEq.accept(doc.content(), "hi");
check.accept(hist.redo());
assertEq.accept(doc.content(), "hi!");
`,
            },
            javascript: `
const doc = new sub.TextDocument();
const hist = new sub.CommandHistory();
hist.run(new sub.AppendCommand(doc, 'hi'));
hist.run(new sub.AppendCommand(doc, '!'));
assertEq(doc.content(), 'hi!');
check(hist.undo());
assertEq(doc.content(), 'hi');
check(hist.redo());
assertEq(doc.content(), 'hi!');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Redo Invalidation & Underflow Invariant',
          description: 'Running a new command after undo clears redo stack; empty undo/redo return false.',
          totalCount: 4,
          driver: {
            cpp: {
              body: `
auto doc = std::make_shared<TextDocument>();
CommandHistory hist;
check(!hist.undo());
hist.run(std::make_shared<AppendCommand>(doc, "A"));
hist.run(std::make_shared<ReplaceCommand>(doc, "B"));
check(hist.undo());
assertEq(doc->content(), std::string("A"));
hist.run(std::make_shared<AppendCommand>(doc, "C"));
check(!hist.redo());
assertEq(doc->content(), std::string("AC"));
`,
            },
            python: `
doc = sub.TextDocument()
hist = sub.CommandHistory()
check(not hist.undo())
hist.run(sub.AppendCommand(doc, "A"))
hist.run(sub.ReplaceCommand(doc, "B"))
check(hist.undo())
assertEq(doc.content(), "A")
hist.run(sub.AppendCommand(doc, "C"))
check(not hist.redo())
assertEq(doc.content(), "AC")
`,
            java: {
              body: `
TextDocument doc = new TextDocument();
CommandHistory hist = new CommandHistory();
check.accept(!hist.undo());
hist.run(new AppendCommand(doc, "A"));
hist.run(new ReplaceCommand(doc, "B"));
check.accept(hist.undo());
assertEq.accept(doc.content(), "A");
hist.run(new AppendCommand(doc, "C"));
check.accept(!hist.redo());
assertEq.accept(doc.content(), "AC");
`,
            },
            javascript: `
const doc = new sub.TextDocument();
const hist = new sub.CommandHistory();
check(!hist.undo());
hist.run(new sub.AppendCommand(doc, 'A'));
hist.run(new sub.ReplaceCommand(doc, 'B'));
check(hist.undo());
assertEq(doc.content(), 'A');
hist.run(new sub.AppendCommand(doc, 'C'));
check(!hist.redo());
assertEq(doc.content(), 'AC');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP UppercaseCommand Probe',
          description: 'Runs a brand-new UppercaseCommand through CommandHistory with undo and redo.',
          totalCount: 3,
          harness: {
            cpp: {
              decl: `
class UppercaseCommand : public EditorCommand {
    std::shared_ptr<TextDocument> doc_;
    std::string prev_;
public:
    explicit UppercaseCommand(std::shared_ptr<TextDocument> doc) : doc_(std::move(doc)) {}
    void execute() override {
        prev_ = doc_->content();
        std::string up = prev_;
        for (char& c : up) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
        doc_->setContent(up);
    }
    void undo() override { doc_->setContent(prev_); }
};
`,
              body: `
auto doc = std::make_shared<TextDocument>();
CommandHistory hist;
hist.run(std::make_shared<AppendCommand>(doc, "hello"));
hist.run(std::make_shared<UppercaseCommand>(doc));
assertEq(doc->content(), std::string("HELLO"));
check(hist.undo());
assertEq(doc->content(), std::string("hello"));
check(hist.redo() && doc->content() == "HELLO");
`,
            },
            python: `
class UppercaseCommand(sub.EditorCommand):
    def __init__(self, doc):
        self._doc = doc
        self._prev = ""
    def execute(self):
        self._prev = self._doc.content()
        self._doc.setContent(self._prev.upper())
    def undo(self):
        self._doc.setContent(self._prev)

doc = sub.TextDocument()
hist = sub.CommandHistory()
hist.run(sub.AppendCommand(doc, "hello"))
hist.run(UppercaseCommand(doc))
assertEq(doc.content(), "HELLO")
check(hist.undo())
assertEq(doc.content(), "hello")
check(hist.redo() and doc.content() == "HELLO")
`,
            java: {
              decl: `
    static class UppercaseCommand implements EditorCommand {
        private final TextDocument doc;
        private String prev = "";
        UppercaseCommand(TextDocument doc) { this.doc = doc; }
        public void execute() { prev = doc.content(); doc.setContent(prev.toUpperCase(Locale.ROOT)); }
        public void undo() { doc.setContent(prev); }
    }
`,
              body: `
TextDocument doc = new TextDocument();
CommandHistory hist = new CommandHistory();
hist.run(new AppendCommand(doc, "hello"));
hist.run(new UppercaseCommand(doc));
assertEq.accept(doc.content(), "HELLO");
check.accept(hist.undo());
assertEq.accept(doc.content(), "hello");
check.accept(hist.redo() && "HELLO".equals(doc.content()));
`,
            },
            javascript: `
class UppercaseCommand extends sub.EditorCommand {
    constructor(doc) { super(); this._doc = doc; this._prev = ''; }
    execute() { this._prev = this._doc.content(); this._doc.setContent(this._prev.toUpperCase()); }
    undo() { this._doc.setContent(this._prev); }
}
const doc = new sub.TextDocument();
const hist = new sub.CommandHistory();
hist.run(new sub.AppendCommand(doc, 'hello'));
hist.run(new UppercaseCommand(doc));
assertEq(doc.content(), 'HELLO');
check(hist.undo());
assertEq(doc.content(), 'hello');
check(hist.redo() && doc.content() === 'HELLO');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class TextDocument {
public:
    std::string text;
};
class CommandHistory {
public:
    void run(TextDocument& d, const std::string& op, const std::string& arg) {
        if (op == "append") d.text += arg;
        else if (op == "replace") d.text = arg;
    }
};
`,
      python: `class TextDocument:
    def __init__(self): self.text = ""
class CommandHistory:
    def run(self, doc, op, arg):
        if op == "append": doc.text += arg
        elif op == "replace": doc.text = arg
`,
      java: `class TextDocument { public String text = ""; }
class CommandHistory {
    public void run(TextDocument doc, String op, String arg) {
        if ("append".equals(op)) doc.text += arg;
        else if ("replace".equals(op)) doc.text = arg;
    }
}
`,
      javascript: `'use strict';
class TextDocument { constructor() { this.text = ''; } }
class CommandHistory {
    run(doc, op, arg) {
        if (op === 'append') doc.text += arg;
        else if (op === 'replace') doc.text = arg;
    }
}
module.exports = { TextDocument, CommandHistory };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>
#include <vector>

class TextDocument {
    std::string text_;
public:
    const std::string& content() const { return text_; }
    void setContent(std::string next) { text_ = std::move(next); }
};

class EditorCommand {
public:
    virtual ~EditorCommand() = default;
    virtual void execute() = 0;
    virtual void undo() = 0;
};

class AppendCommand : public EditorCommand {
    std::shared_ptr<TextDocument> doc_;
    std::string suffix_;
    std::string prev_;
public:
    AppendCommand(std::shared_ptr<TextDocument> doc, std::string suffix)
        : doc_(std::move(doc)), suffix_(std::move(suffix)) {}
    void execute() override {
        prev_ = doc_->content();
        doc_->setContent(prev_ + suffix_);
    }
    void undo() override { doc_->setContent(prev_); }
};

class ReplaceCommand : public EditorCommand {
    std::shared_ptr<TextDocument> doc_;
    std::string next_;
    std::string prev_;
public:
    ReplaceCommand(std::shared_ptr<TextDocument> doc, std::string nextText)
        : doc_(std::move(doc)), next_(std::move(nextText)) {}
    void execute() override {
        prev_ = doc_->content();
        doc_->setContent(next_);
    }
    void undo() override { doc_->setContent(prev_); }
};

class CommandHistory {
    std::vector<std::shared_ptr<EditorCommand>> undoStack_;
    std::vector<std::shared_ptr<EditorCommand>> redoStack_;
public:
    void run(std::shared_ptr<EditorCommand> cmd) {
        cmd->execute();
        undoStack_.push_back(std::move(cmd));
        redoStack_.clear();
    }
    bool undo() {
        if (undoStack_.empty()) return false;
        auto cmd = std::move(undoStack_.back());
        undoStack_.pop_back();
        cmd->undo();
        redoStack_.push_back(std::move(cmd));
        return true;
    }
    bool redo() {
        if (redoStack_.empty()) return false;
        auto cmd = std::move(redoStack_.back());
        redoStack_.pop_back();
        cmd->execute();
        undoStack_.push_back(std::move(cmd));
        return true;
    }
};
`,
      python: `from abc import ABC, abstractmethod

class TextDocument:
    def __init__(self): self._text = ""
    def content(self): return self._text
    def setContent(self, text): self._text = text

class EditorCommand(ABC):
    @abstractmethod
    def execute(self): raise NotImplementedError
    @abstractmethod
    def undo(self): raise NotImplementedError

class AppendCommand(EditorCommand):
    def __init__(self, doc, suffix):
        self._doc = doc
        self._suffix = suffix
        self._prev = ""
    def execute(self):
        self._prev = self._doc.content()
        self._doc.setContent(self._prev + self._suffix)
    def undo(self):
        self._doc.setContent(self._prev)

class ReplaceCommand(EditorCommand):
    def __init__(self, doc, next_text):
        self._doc = doc
        self._next = next_text
        self._prev = ""
    def execute(self):
        self._prev = self._doc.content()
        self._doc.setContent(self._next)
    def undo(self):
        self._doc.setContent(self._prev)

class CommandHistory:
    def __init__(self):
        self._undo = []
        self._redo = []
    def run(self, cmd):
        cmd.execute()
        self._undo.append(cmd)
        self._redo.clear()
    def undo(self):
        if not self._undo: return False
        cmd = self._undo.pop()
        cmd.undo()
        self._redo.append(cmd)
        return True
    def redo(self):
        if not self._redo: return False
        cmd = self._redo.pop()
        cmd.execute()
        self._undo.append(cmd)
        return True
`,
      java: `import java.util.*;

class TextDocument {
    private String text = "";
    public String content() { return text; }
    public void setContent(String text) { this.text = text; }
}

interface EditorCommand {
    void execute();
    void undo();
}

class AppendCommand implements EditorCommand {
    private final TextDocument doc;
    private final String suffix;
    private String prev = "";
    public AppendCommand(TextDocument doc, String suffix) { this.doc = doc; this.suffix = suffix; }
    public void execute() { prev = doc.content(); doc.setContent(prev + suffix); }
    public void undo() { doc.setContent(prev); }
}

class ReplaceCommand implements EditorCommand {
    private final TextDocument doc;
    private final String next;
    private String prev = "";
    public ReplaceCommand(TextDocument doc, String next) { this.doc = doc; this.next = next; }
    public void execute() { prev = doc.content(); doc.setContent(next); }
    public void undo() { doc.setContent(prev); }
}

class CommandHistory {
    private final Deque<EditorCommand> undoStack = new ArrayDeque<>();
    private final Deque<EditorCommand> redoStack = new ArrayDeque<>();
    public void run(EditorCommand cmd) {
        cmd.execute();
        undoStack.push(cmd);
        redoStack.clear();
    }
    public boolean undo() {
        if (undoStack.isEmpty()) return false;
        EditorCommand cmd = undoStack.pop();
        cmd.undo();
        redoStack.push(cmd);
        return true;
    }
    public boolean redo() {
        if (redoStack.isEmpty()) return false;
        EditorCommand cmd = redoStack.pop();
        cmd.execute();
        undoStack.push(cmd);
        return true;
    }
}
`,
      javascript: `'use strict';
class TextDocument {
    constructor() { this._text = ''; }
    content() { return this._text; }
    setContent(text) { this._text = text; }
}
class EditorCommand {
    execute() { throw new Error('Abstract'); }
    undo() { throw new Error('Abstract'); }
}
class AppendCommand extends EditorCommand {
    constructor(doc, suffix) { super(); this._doc = doc; this._suffix = suffix; this._prev = ''; }
    execute() { this._prev = this._doc.content(); this._doc.setContent(this._prev + this._suffix); }
    undo() { this._doc.setContent(this._prev); }
}
class ReplaceCommand extends EditorCommand {
    constructor(doc, next) { super(); this._doc = doc; this._next = next; this._prev = ''; }
    execute() { this._prev = this._doc.content(); this._doc.setContent(this._next); }
    undo() { this._doc.setContent(this._prev); }
}
class CommandHistory {
    constructor() { this._undo = []; this._redo = []; }
    run(cmd) {
        cmd.execute();
        this._undo.push(cmd);
        this._redo = [];
    }
    undo() {
        if (!this._undo.length) return false;
        const cmd = this._undo.pop();
        cmd.undo();
        this._redo.push(cmd);
        return true;
    }
    redo() {
        if (!this._redo.length) return false;
        const cmd = this._redo.pop();
        cmd.execute();
        this._undo.push(cmd);
        return true;
    }
}
module.exports = { TextDocument, EditorCommand, AppendCommand, ReplaceCommand, CommandHistory };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: CommandHistory uses dynamic_cast type dispatch
        `#include <memory>
#include <string>
#include <vector>
class TextDocument { std::string t_; public: const std::string& content() const { return t_; } void setContent(std::string s) { t_ = std::move(s); } };
class EditorCommand { public: virtual ~EditorCommand() = default; virtual void execute() = 0; virtual void undo() = 0; };
class AppendCommand : public EditorCommand { std::shared_ptr<TextDocument> d; std::string s; public: AppendCommand(std::shared_ptr<TextDocument> d, std::string s) : d(d), s(s) {} void execute() override {} void undo() override {} };
class ReplaceCommand : public EditorCommand { std::shared_ptr<TextDocument> d; std::string s; public: ReplaceCommand(std::shared_ptr<TextDocument> d, std::string s) : d(d), s(s) {} void execute() override {} void undo() override {} };
class CommandHistory {
    std::vector<std::shared_ptr<EditorCommand>> u;
public:
    void run(std::shared_ptr<EditorCommand> c) {
        if (dynamic_cast<AppendCommand*>(c.get())) c->execute();
        else if (dynamic_cast<ReplaceCommand*>(c.get())) c->execute();
        u.push_back(c);
    }
    bool undo() { return false; }
    bool redo() { return false; }
};
`,
        // Mutant 2: Forgets to clear redoStack_ on run() (fails Phase B)
        `#include <memory>
#include <string>
#include <vector>
class TextDocument { std::string text_; public: const std::string& content() const { return text_; } void setContent(std::string s) { text_ = std::move(s); } };
class EditorCommand { public: virtual ~EditorCommand() = default; virtual void execute() = 0; virtual void undo() = 0; };
class AppendCommand : public EditorCommand {
    std::shared_ptr<TextDocument> d; std::string s, p;
public:
    AppendCommand(std::shared_ptr<TextDocument> d, std::string s) : d(d), s(s) {}
    void execute() override { p = d->content(); d->setContent(p + s); }
    void undo() override { d->setContent(p); }
};
class ReplaceCommand : public EditorCommand {
    std::shared_ptr<TextDocument> d; std::string n, p;
public:
    ReplaceCommand(std::shared_ptr<TextDocument> d, std::string n) : d(d), n(n) {}
    void execute() override { p = d->content(); d->setContent(n); }
    void undo() override { d->setContent(p); }
};
class CommandHistory {
    std::vector<std::shared_ptr<EditorCommand>> undo_, redo_;
public:
    void run(std::shared_ptr<EditorCommand> c) { c->execute(); undo_.push_back(std::move(c)); }
    bool undo() { if (undo_.empty()) return false; auto c = undo_.back(); undo_.pop_back(); c->undo(); redo_.push_back(c); return true; }
    bool redo() { if (redo_.empty()) return false; auto c = redo_.back(); redo_.pop_back(); c->execute(); undo_.push_back(c); return true; }
};
`,
      ],
      python: [
        `from abc import ABC
class TextDocument:
    def __init__(self): self._t = ""
    def content(self): return self._t
    def setContent(self, s): self._t = s
class EditorCommand(ABC):
    def execute(self): raise NotImplementedError
    def undo(self): raise NotImplementedError
class AppendCommand(EditorCommand):
    def __init__(self, d, s): pass
    def execute(self): pass
    def undo(self): pass
class ReplaceCommand(EditorCommand):
    def __init__(self, d, s): pass
    def execute(self): pass
    def undo(self): pass
class CommandHistory:
    def __init__(self): self._u = []
    def run(self, c):
        if isinstance(c, AppendCommand): c.execute()
        elif isinstance(c, ReplaceCommand): c.execute()
        self._u.append(c)
    def undo(self): return False
    def redo(self): return False
`,
        `from abc import ABC, abstractmethod
class TextDocument:
    def __init__(self): self._t = ""
    def content(self): return self._t
    def setContent(self, s): self._t = s
class EditorCommand(ABC):
    @abstractmethod
    def execute(self): raise NotImplementedError
    @abstractmethod
    def undo(self): raise NotImplementedError
class AppendCommand(EditorCommand):
    def __init__(self, d, s): self._d = d; self._s = s; self._p = ""
    def execute(self): self._p = self._d.content(); self._d.setContent(self._p + self._s)
    def undo(self): self._d.setContent(self._p)
class ReplaceCommand(EditorCommand):
    def __init__(self, d, s): self._d = d; self._s = s; self._p = ""
    def execute(self): self._p = self._d.content(); self._d.setContent(self._s)
    def undo(self): self._d.setContent(self._p)
class CommandHistory:
    def __init__(self): self._u = []; self._r = []
    def run(self, c): c.execute(); self._u.append(c)
    def undo(self):
        if not self._u: return False
        c = self._u.pop(); c.undo(); self._r.append(c); return True
    def redo(self):
        if not self._r: return False
        c = self._r.pop(); c.execute(); self._u.append(c); return True
`,
      ],
      java: [
        `import java.util.*;
class TextDocument { private String t = ""; public String content() { return t; } public void setContent(String s) { t = s; } }
interface EditorCommand { void execute(); void undo(); }
class AppendCommand implements EditorCommand { public AppendCommand(TextDocument d, String s) {} public void execute() {} public void undo() {} }
class ReplaceCommand implements EditorCommand { public ReplaceCommand(TextDocument d, String s) {} public void execute() {} public void undo() {} }
class CommandHistory {
    private final Deque<EditorCommand> u = new ArrayDeque<>();
    public void run(EditorCommand c) {
        if (c instanceof AppendCommand) c.execute();
        else if (c instanceof ReplaceCommand) c.execute();
        u.push(c);
    }
    public boolean undo() { return false; }
    public boolean redo() { return false; }
}
`,
        `import java.util.*;
class TextDocument { private String t = ""; public String content() { return t; } public void setContent(String s) { t = s; } }
interface EditorCommand { void execute(); void undo(); }
class AppendCommand implements EditorCommand {
    private final TextDocument d; private final String s; private String p = "";
    public AppendCommand(TextDocument d, String s) { this.d = d; this.s = s; }
    public void execute() { p = d.content(); d.setContent(p + s); }
    public void undo() { d.setContent(p); }
}
class ReplaceCommand implements EditorCommand {
    private final TextDocument d; private final String s; private String p = "";
    public ReplaceCommand(TextDocument d, String s) { this.d = d; this.s = s; }
    public void execute() { p = d.content(); d.setContent(s); }
    public void undo() { d.setContent(p); }
}
class CommandHistory {
    private final Deque<EditorCommand> u = new ArrayDeque<>(), r = new ArrayDeque<>();
    public void run(EditorCommand c) { c.execute(); u.push(c); }
    public boolean undo() { if (u.isEmpty()) return false; EditorCommand c = u.pop(); c.undo(); r.push(c); return true; }
    public boolean redo() { if (r.isEmpty()) return false; EditorCommand c = r.pop(); c.execute(); u.push(c); return true; }
}
`,
      ],
      javascript: [
        `'use strict';
class TextDocument { constructor() { this._t = ''; } content() { return this._t; } setContent(s) { this._t = s; } }
class EditorCommand { execute() {} undo() {} }
class AppendCommand extends EditorCommand { execute() {} undo() {} }
class ReplaceCommand extends EditorCommand { execute() {} undo() {} }
class CommandHistory {
    constructor() { this._u = []; }
    run(c) {
        if (c instanceof AppendCommand) c.execute();
        else if (c instanceof ReplaceCommand) c.execute();
        this._u.push(c);
    }
    undo() { return false; }
    redo() { return false; }
}
module.exports = { TextDocument, EditorCommand, AppendCommand, ReplaceCommand, CommandHistory };
`,
        `'use strict';
class TextDocument { constructor() { this._t = ''; } content() { return this._t; } setContent(s) { this._t = s; } }
class EditorCommand { execute() { throw new Error('Abstract'); } undo() { throw new Error('Abstract'); } }
class AppendCommand extends EditorCommand {
    constructor(d, s) { super(); this._d = d; this._s = s; this._p = ''; }
    execute() { this._p = this._d.content(); this._d.setContent(this._p + this._s); }
    undo() { this._d.setContent(this._p); }
}
class ReplaceCommand extends EditorCommand {
    constructor(d, s) { super(); this._d = d; this._s = s; this._p = ''; }
    execute() { this._p = this._d.content(); this._d.setContent(this._s); }
    undo() { this._d.setContent(this._p); }
}
class CommandHistory {
    constructor() { this._u = []; this._r = []; }
    run(c) { c.execute(); this._u.push(c); }
    undo() { if (!this._u.length) return false; const c = this._u.pop(); c.undo(); this._r.push(c); return true; }
    redo() { if (!this._r.length) return false; const c = this._r.pop(); c.execute(); this._u.push(c); return true; }
}
module.exports = { TextDocument, EditorCommand, AppendCommand, ReplaceCommand, CommandHistory };
`,
      ],
    },
    editorial: {
      vi: 'Command đóng gói mỗi thao tác cùng dữ liệu hoàn tác vào đối tượng `EditorCommand` độc lập, giúp `CommandHistory` quản lý stack giao dịch chính xác.',
      en: 'Command encapsulates each edit and its inverse inside an `EditorCommand` object, keeping `CommandHistory` decoupled and redo-safe.',
    },
  },

  {
    slug: '13-state-order-lifecycle',
    title: 'State: Vòng đời đơn hàng với máy trạng thái đa hình',
    difficulty: 'hard',
    tags: ['design-pattern', 'behavioral', 'state', 'ocp'],
    statement: {
      vi: '`OrderContext` hiện đang lưu chuỗi `status` và dùng `switch`/`if-else` khổng lồ cho `pay()`, `ship()`, `cancel()`. Hãy tái cấu trúc theo **State**:\n- Interface `OrderState`: `name()`, `pay(ctx)`, `ship(ctx)`, `cancel(ctx)` (trả về `bool`).\n- Các trạng thái: `PendingState` (`"PENDING"`), `PaidState` (`"PAID"`), `ShippedState` (`"SHIPPED"`), `CancelledState` (`"CANCELLED"`).\n- Chuyển đổi hợp lệ: `PENDING->pay->PAID`, `PENDING->cancel->CANCELLED`, `PAID->ship->SHIPPED`, `PAID->cancel->CANCELLED`. Chuyển đổi bất hợp pháp trả `false` và giữ nguyên trạng thái.\n- `OrderContext` khởi tạo ở `PendingState`, có `setState(state)`, `stateName()`, `pay()`, `ship()`, `cancel()`.',
      en: 'Refactor `OrderContext` to **State**: `OrderState` (`name`, `pay`, `ship`, `cancel`), `PendingState`, `PaidState`, `ShippedState`, `CancelledState`, and encapsulated `OrderContext` delegating transitions to the current state.',
    },
    samples: [{ input: { actions: ['pay', 'ship'] }, expected: 'SHIPPED' }],
    testcases: [
      { id: 'case-01', input: { actions: ['pay', 'ship'] }, expected: 'SHIPPED', hidden: false },
      { id: 'case-02', input: { illegal: 'ship_from_pending' }, expected: false, hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'state-order-lifecycle',
      patternName: 'State',
      patternFamily: 'behavioral',
      antiPattern: { name: 'Status String Switch', smell: 'OrderContext switches on string status in every transition method' },
      umlGraph: {
        nodes: [
          { id: 'OrderState', label: 'OrderState', stereotype: 'interface' },
          { id: 'PendingState', label: 'PendingState' },
          { id: 'PaidState', label: 'PaidState' },
          { id: 'ShippedState', label: 'ShippedState' },
          { id: 'CancelledState', label: 'CancelledState' },
          { id: 'OrderContext', label: 'OrderContext' },
        ],
        edges: [
          { from: 'PendingState', to: 'OrderState', kind: 'implements' },
          { from: 'PaidState', to: 'OrderState', kind: 'implements' },
          { from: 'ShippedState', to: 'OrderState', kind: 'implements' },
          { from: 'CancelledState', to: 'OrderState', kind: 'implements' },
          { from: 'OrderContext', to: 'OrderState', kind: 'owns' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'OrderContext', message: 'pay()' },
        { step: 2, from: 'OrderContext', to: 'OrderState', message: 'pay(this) -> setState(nextState)' },
      ],
      tradeoffs: {
        pros: ['Eliminates status switch statements across transitions', 'Makes illegal transitions explicit per state class'],
        cons: ['Increases number of state classes'],
        whenToUse: 'When an object changes behavior drastically depending on its lifecycle state.',
      },
      structuralRules: [
        {
          id: 'declare-state-types',
          kind: 'require_declarations',
          abstractOrInterface: ['OrderState'],
          classes: ['OrderState', 'PendingState', 'PaidState', 'ShippedState', 'CancelledState', 'OrderContext'],
          methods: [
            { name: 'pay', owner: 'OrderState' },
            { name: 'ship', owner: 'OrderState' },
            { name: 'cancel', owner: 'OrderState' },
            { name: 'setState', owner: 'OrderContext' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-status-switch-in-context', kind: 'forbid_type_dispatch', targets: ['OrderContext'] },
        {
          id: 'context-delegates-to-state',
          kind: 'require_delegation',
          fromClasses: ['OrderContext'],
          collaboratorTypes: ['OrderState'],
          delegatedMethods: ['pay', 'ship', 'cancel', 'name'],
          minSubclasses: [{ base: 'OrderState', count: 4 }],
        },
        {
          id: 'encapsulate-order-context',
          kind: 'require_encapsulation',
          classesToCheck: ['OrderContext'],
          requirePrivateFields: true,
          forbiddenPublicFields: ['status', 'state'],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Valid order lifecycle transitions succeed cleanly.',
          totalCount: 4,
          driver: {
            cpp: {
              body: `
OrderContext o;
assertEq(o.stateName(), std::string("PENDING"));
check(o.pay());
assertEq(o.stateName(), std::string("PAID"));
check(o.ship());
assertEq(o.stateName(), std::string("SHIPPED"));
`,
            },
            python: `
o = sub.OrderContext()
assertEq(o.stateName(), "PENDING")
check(o.pay())
assertEq(o.stateName(), "PAID")
check(o.ship())
assertEq(o.stateName(), "SHIPPED")
`,
            java: {
              body: `
OrderContext o = new OrderContext();
assertEq.accept(o.stateName(), "PENDING");
check.accept(o.pay());
assertEq.accept(o.stateName(), "PAID");
check.accept(o.ship());
assertEq.accept(o.stateName(), "SHIPPED");
`,
            },
            javascript: `
const o = new sub.OrderContext();
assertEq(o.stateName(), 'PENDING');
check(o.pay());
assertEq(o.stateName(), 'PAID');
check(o.ship());
assertEq(o.stateName(), 'SHIPPED');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Illegal Transition Rejection Invariant',
          description: 'Illegal transitions return false and preserve current state.',
          totalCount: 4,
          driver: {
            cpp: {
              body: `
OrderContext o;
check(!o.ship());
assertEq(o.stateName(), std::string("PENDING"));
check(o.cancel());
assertEq(o.stateName(), std::string("CANCELLED"));
check(!o.pay() && o.stateName() == "CANCELLED");
`,
            },
            python: `
o = sub.OrderContext()
check(not o.ship())
assertEq(o.stateName(), "PENDING")
check(o.cancel())
assertEq(o.stateName(), "CANCELLED")
check(not o.pay() and o.stateName() == "CANCELLED")
`,
            java: {
              body: `
OrderContext o = new OrderContext();
check.accept(!o.ship());
assertEq.accept(o.stateName(), "PENDING");
check.accept(o.cancel());
assertEq.accept(o.stateName(), "CANCELLED");
check.accept(!o.pay() && "CANCELLED".equals(o.stateName()));
`,
            },
            javascript: `
const o = new sub.OrderContext();
check(!o.ship());
assertEq(o.stateName(), 'PENDING');
check(o.cancel());
assertEq(o.stateName(), 'CANCELLED');
check(!o.pay() && o.stateName() === 'CANCELLED');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP OnHoldState Probe',
          description: 'Injects a custom OnHoldState into OrderContext.',
          totalCount: 3,
          harness: {
            cpp: {
              decl: `
class OnHoldState : public OrderState {
public:
    std::string name() const override { return "ON_HOLD"; }
    bool pay(OrderContext& ctx) override { ctx.setState(std::make_shared<PaidState>()); return true; }
    bool ship(OrderContext&) override { return false; }
    bool cancel(OrderContext& ctx) override { ctx.setState(std::make_shared<CancelledState>()); return true; }
};
`,
              body: `
OrderContext o;
o.setState(std::make_shared<OnHoldState>());
assertEq(o.stateName(), std::string("ON_HOLD"));
check(!o.ship());
check(o.pay() && o.stateName() == "PAID");
`,
            },
            python: `
class OnHoldState(sub.OrderState):
    def name(self): return "ON_HOLD"
    def pay(self, ctx): ctx.setState(sub.PaidState()); return True
    def ship(self, ctx): return False
    def cancel(self, ctx): ctx.setState(sub.CancelledState()); return True

o = sub.OrderContext()
o.setState(OnHoldState())
assertEq(o.stateName(), "ON_HOLD")
check(not o.ship())
check(o.pay() and o.stateName() == "PAID")
`,
            java: {
              decl: `
    static class OnHoldState implements OrderState {
        public String name() { return "ON_HOLD"; }
        public boolean pay(OrderContext ctx) { ctx.setState(new PaidState()); return true; }
        public boolean ship(OrderContext ctx) { return false; }
        public boolean cancel(OrderContext ctx) { ctx.setState(new CancelledState()); return true; }
    }
`,
              body: `
OrderContext o = new OrderContext();
o.setState(new OnHoldState());
assertEq.accept(o.stateName(), "ON_HOLD");
check.accept(!o.ship());
check.accept(o.pay() && "PAID".equals(o.stateName()));
`,
            },
            javascript: `
class OnHoldState extends sub.OrderState {
    name() { return 'ON_HOLD'; }
    pay(ctx) { ctx.setState(new sub.PaidState()); return true; }
    ship() { return false; }
    cancel(ctx) { ctx.setState(new sub.CancelledState()); return true; }
}
const o = new sub.OrderContext();
o.setState(new OnHoldState());
assertEq(o.stateName(), 'ON_HOLD');
check(!o.ship());
check(o.pay() && o.stateName() === 'PAID');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class OrderContext {
public:
    std::string status = "PENDING";
    bool pay() {
        if (status == "PENDING") { status = "PAID"; return true; }
        return false;
    }
    bool ship() {
        if (status == "PAID") { status = "SHIPPED"; return true; }
        return false;
    }
    bool cancel() {
        if (status == "PENDING" || status == "PAID") { status = "CANCELLED"; return true; }
        return false;
    }
};
`,
      python: `class OrderContext:
    def __init__(self): self.status = "PENDING"
    def pay(self):
        if self.status == "PENDING": self.status = "PAID"; return True
        return False
    def ship(self):
        if self.status == "PAID": self.status = "SHIPPED"; return True
        return False
    def cancel(self):
        if self.status in ("PENDING", "PAID"): self.status = "CANCELLED"; return True
        return False
`,
      java: `class OrderContext {
    public String status = "PENDING";
    public boolean pay() { if ("PENDING".equals(status)) { status = "PAID"; return true; } return false; }
    public boolean ship() { if ("PAID".equals(status)) { status = "SHIPPED"; return true; } return false; }
    public boolean cancel() { if ("PENDING".equals(status) || "PAID".equals(status)) { status = "CANCELLED"; return true; } return false; }
}
`,
      javascript: `'use strict';
class OrderContext {
    constructor() { this.status = 'PENDING'; }
    pay() { if (this.status === 'PENDING') { this.status = 'PAID'; return true; } return false; }
    ship() { if (this.status === 'PAID') { this.status = 'SHIPPED'; return true; } return false; }
    cancel() { if (this.status === 'PENDING' || this.status === 'PAID') { this.status = 'CANCELLED'; return true; } return false; }
}
module.exports = { OrderContext };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

class OrderContext;

class OrderState {
public:
    virtual ~OrderState() = default;
    virtual std::string name() const = 0;
    virtual bool pay(OrderContext& ctx) = 0;
    virtual bool ship(OrderContext& ctx) = 0;
    virtual bool cancel(OrderContext& ctx) = 0;
};

class OrderContext {
    std::shared_ptr<OrderState> state_;
public:
    OrderContext();
    void setState(std::shared_ptr<OrderState> s) { state_ = std::move(s); }
    std::string stateName() const;
    bool pay();
    bool ship();
    bool cancel();
};

class ShippedState : public OrderState {
public:
    std::string name() const override { return "SHIPPED"; }
    bool pay(OrderContext&) override { return false; }
    bool ship(OrderContext&) override { return false; }
    bool cancel(OrderContext&) override { return false; }
};

class CancelledState : public OrderState {
public:
    std::string name() const override { return "CANCELLED"; }
    bool pay(OrderContext&) override { return false; }
    bool ship(OrderContext&) override { return false; }
    bool cancel(OrderContext&) override { return false; }
};

class PaidState : public OrderState {
public:
    std::string name() const override { return "PAID"; }
    bool pay(OrderContext&) override { return false; }
    bool ship(OrderContext& ctx) override { ctx.setState(std::make_shared<ShippedState>()); return true; }
    bool cancel(OrderContext& ctx) override { ctx.setState(std::make_shared<CancelledState>()); return true; }
};

class PendingState : public OrderState {
public:
    std::string name() const override { return "PENDING"; }
    bool pay(OrderContext& ctx) override { ctx.setState(std::make_shared<PaidState>()); return true; }
    bool ship(OrderContext&) override { return false; }
    bool cancel(OrderContext& ctx) override { ctx.setState(std::make_shared<CancelledState>()); return true; }
};

inline OrderContext::OrderContext() : state_(std::make_shared<PendingState>()) {}
inline std::string OrderContext::stateName() const { return state_->name(); }
inline bool OrderContext::pay() { return state_->pay(*this); }
inline bool OrderContext::ship() { return state_->ship(*this); }
inline bool OrderContext::cancel() { return state_->cancel(*this); }
`,
      python: `from abc import ABC, abstractmethod

class OrderState(ABC):
    @abstractmethod
    def name(self): raise NotImplementedError
    @abstractmethod
    def pay(self, ctx): raise NotImplementedError
    @abstractmethod
    def ship(self, ctx): raise NotImplementedError
    @abstractmethod
    def cancel(self, ctx): raise NotImplementedError

class ShippedState(OrderState):
    def name(self): return "SHIPPED"
    def pay(self, ctx): return False
    def ship(self, ctx): return False
    def cancel(self, ctx): return False

class CancelledState(OrderState):
    def name(self): return "CANCELLED"
    def pay(self, ctx): return False
    def ship(self, ctx): return False
    def cancel(self, ctx): return False

class PaidState(OrderState):
    def name(self): return "PAID"
    def pay(self, ctx): return False
    def ship(self, ctx): ctx.setState(ShippedState()); return True
    def cancel(self, ctx): ctx.setState(CancelledState()); return True

class PendingState(OrderState):
    def name(self): return "PENDING"
    def pay(self, ctx): ctx.setState(PaidState()); return True
    def ship(self, ctx): return False
    def cancel(self, ctx): ctx.setState(CancelledState()); return True

class OrderContext:
    def __init__(self): self._state = PendingState()
    def setState(self, s): self._state = s
    def stateName(self): return self._state.name()
    def pay(self): return self._state.pay(self)
    def ship(self): return self._state.ship(self)
    def cancel(self): return self._state.cancel(self)
`,
      java: `interface OrderState {
    String name();
    boolean pay(OrderContext ctx);
    boolean ship(OrderContext ctx);
    boolean cancel(OrderContext ctx);
}

class ShippedState implements OrderState {
    public String name() { return "SHIPPED"; }
    public boolean pay(OrderContext ctx) { return false; }
    public boolean ship(OrderContext ctx) { return false; }
    public boolean cancel(OrderContext ctx) { return false; }
}

class CancelledState implements OrderState {
    public String name() { return "CANCELLED"; }
    public boolean pay(OrderContext ctx) { return false; }
    public boolean ship(OrderContext ctx) { return false; }
    public boolean cancel(OrderContext ctx) { return false; }
}

class PaidState implements OrderState {
    public String name() { return "PAID"; }
    public boolean pay(OrderContext ctx) { return false; }
    public boolean ship(OrderContext ctx) { ctx.setState(new ShippedState()); return true; }
    public boolean cancel(OrderContext ctx) { ctx.setState(new CancelledState()); return true; }
}

class PendingState implements OrderState {
    public String name() { return "PENDING"; }
    public boolean pay(OrderContext ctx) { ctx.setState(new PaidState()); return true; }
    public boolean ship(OrderContext ctx) { return false; }
    public boolean cancel(OrderContext ctx) { ctx.setState(new CancelledState()); return true; }
}

class OrderContext {
    private OrderState state = new PendingState();
    public void setState(OrderState s) { this.state = s; }
    public String stateName() { return state.name(); }
    public boolean pay() { return state.pay(this); }
    public boolean ship() { return state.ship(this); }
    public boolean cancel() { return state.cancel(this); }
}
`,
      javascript: `'use strict';
class OrderState {
    name() { throw new Error('Abstract'); }
    pay() { throw new Error('Abstract'); }
    ship() { throw new Error('Abstract'); }
    cancel() { throw new Error('Abstract'); }
}
class ShippedState extends OrderState {
    name() { return 'SHIPPED'; }
    pay() { return false; }
    ship() { return false; }
    cancel() { return false; }
}
class CancelledState extends OrderState {
    name() { return 'CANCELLED'; }
    pay() { return false; }
    ship() { return false; }
    cancel() { return false; }
}
class PaidState extends OrderState {
    name() { return 'PAID'; }
    pay() { return false; }
    ship(ctx) { ctx.setState(new ShippedState()); return true; }
    cancel(ctx) { ctx.setState(new CancelledState()); return true; }
}
class PendingState extends OrderState {
    name() { return 'PENDING'; }
    pay(ctx) { ctx.setState(new PaidState()); return true; }
    ship() { return false; }
    cancel(ctx) { ctx.setState(new CancelledState()); return true; }
}
class OrderContext {
    constructor() { this._state = new PendingState(); }
    setState(s) { this._state = s; }
    stateName() { return this._state.name(); }
    pay() { return this._state.pay(this); }
    ship() { return this._state.ship(this); }
    cancel() { return this._state.cancel(this); }
}
module.exports = { OrderState, PendingState, PaidState, ShippedState, CancelledState, OrderContext };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: if/else state dispatch inside OrderContext
        `#include <memory>
#include <string>
class OrderContext;
class OrderState { public: virtual ~OrderState() = default; virtual std::string name() const = 0; virtual bool pay(OrderContext&) = 0; virtual bool ship(OrderContext&) = 0; virtual bool cancel(OrderContext&) = 0; };
class ShippedState : public OrderState { public: std::string name() const override { return "SHIPPED"; } bool pay(OrderContext&) override { return false; } bool ship(OrderContext&) override { return false; } bool cancel(OrderContext&) override { return false; } };
class CancelledState : public OrderState { public: std::string name() const override { return "CANCELLED"; } bool pay(OrderContext&) override { return false; } bool ship(OrderContext&) override { return false; } bool cancel(OrderContext&) override { return false; } };
class PaidState : public OrderState { public: std::string name() const override { return "PAID"; } bool pay(OrderContext&) override { return false; } bool ship(OrderContext&) override { return true; } bool cancel(OrderContext&) override { return true; } };
class PendingState : public OrderState { public: std::string name() const override { return "PENDING"; } bool pay(OrderContext&) override { return true; } bool ship(OrderContext&) override { return false; } bool cancel(OrderContext&) override { return true; } };
class OrderContext {
    std::shared_ptr<OrderState> s_ = std::make_shared<PendingState>();
public:
    void setState(std::shared_ptr<OrderState> s) { s_ = std::move(s); }
    std::string stateName() const { return s_->name(); }
    bool pay() {
        if (s_->name() == "PENDING") { s_ = std::make_shared<PaidState>(); return true; }
        else if (s_->name() == "PAID") return false;
        return false;
    }
    bool ship() { return s_->ship(*this); }
    bool cancel() { return s_->cancel(*this); }
};
`,
        // Mutant 2: Allows illegal ship() from PendingState! (fails Phase B)
        `#include <memory>
#include <string>
class OrderContext;
class OrderState { public: virtual ~OrderState() = default; virtual std::string name() const = 0; virtual bool pay(OrderContext&) = 0; virtual bool ship(OrderContext&) = 0; virtual bool cancel(OrderContext&) = 0; };
class OrderContext {
    std::shared_ptr<OrderState> state_;
public:
    OrderContext();
    void setState(std::shared_ptr<OrderState> s) { state_ = std::move(s); }
    std::string stateName() const { return state_->name(); }
    bool pay() { return state_->pay(*this); }
    bool ship() { return state_->ship(*this); }
    bool cancel() { return state_->cancel(*this); }
};
class ShippedState : public OrderState { public: std::string name() const override { return "SHIPPED"; } bool pay(OrderContext&) override { return false; } bool ship(OrderContext&) override { return false; } bool cancel(OrderContext&) override { return false; } };
class CancelledState : public OrderState { public: std::string name() const override { return "CANCELLED"; } bool pay(OrderContext&) override { return false; } bool ship(OrderContext&) override { return false; } bool cancel(OrderContext&) override { return false; } };
class PaidState : public OrderState { public: std::string name() const override { return "PAID"; } bool pay(OrderContext&) override { return false; } bool ship(OrderContext& c) override { c.setState(std::make_shared<ShippedState>()); return true; } bool cancel(OrderContext& c) override { c.setState(std::make_shared<CancelledState>()); return true; } };
class PendingState : public OrderState { public: std::string name() const override { return "PENDING"; } bool pay(OrderContext& c) override { c.setState(std::make_shared<PaidState>()); return true; } bool ship(OrderContext& c) override { c.setState(std::make_shared<ShippedState>()); return true; } bool cancel(OrderContext& c) override { c.setState(std::make_shared<CancelledState>()); return true; } };
inline OrderContext::OrderContext() : state_(std::make_shared<PendingState>()) {}
`,
      ],
      python: [
        `from abc import ABC
class OrderState(ABC): pass
class ShippedState(OrderState):
    def name(self): return "SHIPPED"
class CancelledState(OrderState):
    def name(self): return "CANCELLED"
class PaidState(OrderState):
    def name(self): return "PAID"
class PendingState(OrderState):
    def name(self): return "PENDING"
class OrderContext:
    def __init__(self): self._s = PendingState()
    def setState(self, s): self._s = s
    def stateName(self): return self._s.name()
    def pay(self):
        if self._s.name() == "PENDING": self._s = PaidState(); return True
        elif self._s.name() == "PAID": return False
        return False
    def ship(self): return False
    def cancel(self): return False
`,
        `from abc import ABC, abstractmethod
class OrderState(ABC):
    @abstractmethod
    def name(self): raise NotImplementedError
    @abstractmethod
    def pay(self, c): raise NotImplementedError
    @abstractmethod
    def ship(self, c): raise NotImplementedError
    @abstractmethod
    def cancel(self, c): raise NotImplementedError
class ShippedState(OrderState):
    def name(self): return "SHIPPED"
    def pay(self, c): return False
    def ship(self, c): return False
    def cancel(self, c): return False
class CancelledState(OrderState):
    def name(self): return "CANCELLED"
    def pay(self, c): return False
    def ship(self, c): return False
    def cancel(self, c): return False
class PaidState(OrderState):
    def name(self): return "PAID"
    def pay(self, c): return False
    def ship(self, c): c.setState(ShippedState()); return True
    def cancel(self, c): c.setState(CancelledState()); return True
class PendingState(OrderState):
    def name(self): return "PENDING"
    def pay(self, c): c.setState(PaidState()); return True
    def ship(self, c): c.setState(ShippedState()); return True
    def cancel(self, c): c.setState(CancelledState()); return True
class OrderContext:
    def __init__(self): self._s = PendingState()
    def setState(self, s): self._s = s
    def stateName(self): return self._s.name()
    def pay(self): return self._s.pay(self)
    def ship(self): return self._s.ship(self)
    def cancel(self): return self._s.cancel(self)
`,
      ],
      java: [
        `interface OrderState { String name(); boolean pay(OrderContext c); boolean ship(OrderContext c); boolean cancel(OrderContext c); }
class ShippedState implements OrderState { public String name() { return "SHIPPED"; } public boolean pay(OrderContext c) { return false; } public boolean ship(OrderContext c) { return false; } public boolean cancel(OrderContext c) { return false; } }
class CancelledState implements OrderState { public String name() { return "CANCELLED"; } public boolean pay(OrderContext c) { return false; } public boolean ship(OrderContext c) { return false; } public boolean cancel(OrderContext c) { return false; } }
class PaidState implements OrderState { public String name() { return "PAID"; } public boolean pay(OrderContext c) { return false; } public boolean ship(OrderContext c) { return true; } public boolean cancel(OrderContext c) { return true; } }
class PendingState implements OrderState { public String name() { return "PENDING"; } public boolean pay(OrderContext c) { return true; } public boolean ship(OrderContext c) { return false; } public boolean cancel(OrderContext c) { return true; } }
class OrderContext {
    private OrderState s = new PendingState();
    public void setState(OrderState s) { this.s = s; }
    public String stateName() { return s.name(); }
    public boolean pay() {
        if ("PENDING".equals(s.name())) { s = new PaidState(); return true; }
        else if ("PAID".equals(s.name())) return false;
        return false;
    }
    public boolean ship() { return s.ship(this); }
    public boolean cancel() { return s.cancel(this); }
}
`,
        `interface OrderState { String name(); boolean pay(OrderContext c); boolean ship(OrderContext c); boolean cancel(OrderContext c); }
class ShippedState implements OrderState { public String name() { return "SHIPPED"; } public boolean pay(OrderContext c) { return false; } public boolean ship(OrderContext c) { return false; } public boolean cancel(OrderContext c) { return false; } }
class CancelledState implements OrderState { public String name() { return "CANCELLED"; } public boolean pay(OrderContext c) { return false; } public boolean ship(OrderContext c) { return false; } public boolean cancel(OrderContext c) { return false; } }
class PaidState implements OrderState { public String name() { return "PAID"; } public boolean pay(OrderContext c) { return false; } public boolean ship(OrderContext c) { c.setState(new ShippedState()); return true; } public boolean cancel(OrderContext c) { c.setState(new CancelledState()); return true; } }
class PendingState implements OrderState { public String name() { return "PENDING"; } public boolean pay(OrderContext c) { c.setState(new PaidState()); return true; } public boolean ship(OrderContext c) { c.setState(new ShippedState()); return true; } public boolean cancel(OrderContext c) { c.setState(new CancelledState()); return true; } }
class OrderContext {
    private OrderState s = new PendingState();
    public void setState(OrderState s) { this.s = s; }
    public String stateName() { return s.name(); }
    public boolean pay() { return s.pay(this); }
    public boolean ship() { return s.ship(this); }
    public boolean cancel() { return s.cancel(this); }
}
`,
      ],
      javascript: [
        `'use strict';
class OrderState { name() {} pay() {} ship() {} cancel() {} }
class ShippedState extends OrderState { name() { return 'SHIPPED'; } }
class CancelledState extends OrderState { name() { return 'CANCELLED'; } }
class PaidState extends OrderState { name() { return 'PAID'; } }
class PendingState extends OrderState { name() { return 'PENDING'; } }
class OrderContext {
    constructor() { this._s = new PendingState(); }
    setState(s) { this._s = s; }
    stateName() { return this._s.name(); }
    pay() {
        if (this._s.name() === 'PENDING') { this._s = new PaidState(); return true; }
        else if (this._s.name() === 'PAID') return false;
        return false;
    }
    ship() { return false; }
    cancel() { return false; }
}
module.exports = { OrderState, PendingState, PaidState, ShippedState, CancelledState, OrderContext };
`,
        `'use strict';
class OrderState { name() { throw new Error('Abstract'); } pay() {} ship() {} cancel() {} }
class ShippedState extends OrderState { name() { return 'SHIPPED'; } pay() { return false; } ship() { return false; } cancel() { return false; } }
class CancelledState extends OrderState { name() { return 'CANCELLED'; } pay() { return false; } ship() { return false; } cancel() { return false; } }
class PaidState extends OrderState { name() { return 'PAID'; } pay() { return false; } ship(c) { c.setState(new ShippedState()); return true; } cancel(c) { c.setState(new CancelledState()); return true; } }
class PendingState extends OrderState { name() { return 'PENDING'; } pay(c) { c.setState(new PaidState()); return true; } ship(c) { c.setState(new ShippedState()); return true; } cancel(c) { c.setState(new CancelledState()); return true; } }
class OrderContext {
    constructor() { this._s = new PendingState(); }
    setState(s) { this._s = s; }
    stateName() { return this._s.name(); }
    pay() { return this._s.pay(this); }
    ship() { return this._s.ship(this); }
    cancel() { return this._s.cancel(this); }
}
module.exports = { OrderState, PendingState, PaidState, ShippedState, CancelledState, OrderContext };
`,
      ],
    },
    editorial: {
      vi: 'State tách mỗi trạng thái thành lớp riêng thực thi `OrderState`, loại bỏ hoàn toàn các nhánh `switch` trong `OrderContext`.',
      en: 'State isolates per-state transition rules in concrete `OrderState` classes while `OrderContext` simply delegates.',
    },
  },

  {
    slug: '14-chain-middleware-guard',
    title: 'Chain of Responsibility: Đường ống Middleware bảo vệ API',
    difficulty: 'medium',
    tags: ['design-pattern', 'behavioral', 'chain-of-responsibility', 'pipeline'],
    statement: {
      vi: '`ApiGateway` hiện lồng hàng loạt `if/else` cứng nhắc để kiểm tra xác thực, giới hạn tốc độ và phân quyền. Hãy tái cấu trúc theo **Chain of Responsibility**:\n- `RequestContext(token, role, rateCount)`.\n- `Middleware` abstract class: `setNext(next)` (trả về `next` để chain fluent), `handle(ctx)` gọi `next->handle(ctx)` nếu còn mắt xích kế tiếp, mặc định trả `"OK"`.\n- `AuthMiddleware`: nếu `token` rỗng trả `"ERR_AUTH"`, ngược lại chuyển tiếp.\n- `RateLimitMiddleware(maxRate)`: nếu `rateCount > maxRate` trả `"ERR_RATE"`, ngược lại chuyển tiếp.\n- `RoleGuardMiddleware(requiredRole)`: nếu `role != requiredRole` trả `"ERR_FORBIDDEN"`, ngược lại chuyển tiếp.',
      en: 'Refactor nested `if/else` gateway checks to **Chain of Responsibility**: `RequestContext`, `Middleware` (`setNext`, `handle`), `AuthMiddleware`, `RateLimitMiddleware`, and `RoleGuardMiddleware`.',
    },
    samples: [{ input: { token: 't', role: 'admin', rate: 2 }, expected: 'OK' }],
    testcases: [
      { id: 'case-01', input: { token: 't', role: 'admin', rate: 2 }, expected: 'OK', hidden: false },
      { id: 'case-02', input: { token: '', role: 'admin', rate: 1 }, expected: 'ERR_AUTH', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'chain-middleware-guard',
      patternName: 'Chain of Responsibility',
      patternFamily: 'behavioral',
      antiPattern: { name: 'Nested Guard Pyramid', smell: 'Fixed procedural if/else block prevents dynamic reordering or short-circuiting' },
      umlGraph: {
        nodes: [
          { id: 'RequestContext', label: 'RequestContext' },
          { id: 'Middleware', label: 'Middleware', stereotype: 'abstract' },
          { id: 'AuthMiddleware', label: 'AuthMiddleware' },
          { id: 'RateLimitMiddleware', label: 'RateLimitMiddleware' },
          { id: 'RoleGuardMiddleware', label: 'RoleGuardMiddleware' },
        ],
        edges: [
          { from: 'AuthMiddleware', to: 'Middleware', kind: 'extends' },
          { from: 'RateLimitMiddleware', to: 'Middleware', kind: 'extends' },
          { from: 'RoleGuardMiddleware', to: 'Middleware', kind: 'extends' },
          { from: 'Middleware', to: 'Middleware', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'AuthMiddleware', message: 'handle(ctx)' },
        { step: 2, from: 'AuthMiddleware', to: 'RateLimitMiddleware', message: 'next.handle(ctx)' },
        { step: 3, from: 'RateLimitMiddleware', to: 'RoleGuardMiddleware', message: 'next.handle(ctx)' },
      ],
      tradeoffs: {
        pros: ['Handlers can be dynamically reordered or inserted', 'Short-circuits immediately on rejection'],
        cons: ['Request flow spans multiple handler objects'],
        whenToUse: 'When a request passes through an extensible, reorderable sequence of guards or processors.',
      },
      structuralRules: [
        {
          id: 'declare-chain-types',
          kind: 'require_declarations',
          abstractOrInterface: ['Middleware'],
          classes: ['RequestContext', 'Middleware', 'AuthMiddleware', 'RateLimitMiddleware', 'RoleGuardMiddleware'],
          methods: [
            { name: 'setNext', owner: 'Middleware' },
            { name: 'handle', owner: 'Middleware' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-switch-in-middleware', kind: 'forbid_type_dispatch', targets: ['Middleware'] },
        {
          id: 'middleware-delegates-next',
          kind: 'require_delegation',
          fromClasses: ['Middleware'],
          collaboratorTypes: ['Middleware'],
          delegatedMethods: ['handle'],
          minSubclasses: [{ base: 'Middleware', count: 3 }],
        },
        {
          id: 'encapsulate-middleware',
          kind: 'require_encapsulation',
          classesToCheck: ['Middleware'],
          requirePrivateFields: true,
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Chain validates auth, rate limit, and role in sequence.',
          totalCount: 4,
          driver: {
            cpp: {
              body: `
auto auth = std::make_shared<AuthMiddleware>();
auto rate = std::make_shared<RateLimitMiddleware>(5);
auto role = std::make_shared<RoleGuardMiddleware>("admin");
auth->setNext(rate)->setNext(role);
assertEq(auth->handle(RequestContext{"tok", "admin", 2}), std::string("OK"));
assertEq(auth->handle(RequestContext{"", "admin", 2}), std::string("ERR_AUTH"));
assertEq(auth->handle(RequestContext{"tok", "admin", 9}), std::string("ERR_RATE"));
assertEq(auth->handle(RequestContext{"tok", "user", 2}), std::string("ERR_FORBIDDEN"));
`,
            },
            python: `
auth = sub.AuthMiddleware()
auth.setNext(sub.RateLimitMiddleware(5)).setNext(sub.RoleGuardMiddleware("admin"))
assertEq(auth.handle(sub.RequestContext("tok", "admin", 2)), "OK")
assertEq(auth.handle(sub.RequestContext("", "admin", 2)), "ERR_AUTH")
assertEq(auth.handle(sub.RequestContext("tok", "admin", 9)), "ERR_RATE")
assertEq(auth.handle(sub.RequestContext("tok", "user", 2)), "ERR_FORBIDDEN")
`,
            java: {
              body: `
AuthMiddleware auth = new AuthMiddleware();
auth.setNext(new RateLimitMiddleware(5)).setNext(new RoleGuardMiddleware("admin"));
assertEq.accept(auth.handle(new RequestContext("tok", "admin", 2)), "OK");
assertEq.accept(auth.handle(new RequestContext("", "admin", 2)), "ERR_AUTH");
assertEq.accept(auth.handle(new RequestContext("tok", "admin", 9)), "ERR_RATE");
assertEq.accept(auth.handle(new RequestContext("tok", "user", 2)), "ERR_FORBIDDEN");
`,
            },
            javascript: `
const auth = new sub.AuthMiddleware();
auth.setNext(new sub.RateLimitMiddleware(5)).setNext(new sub.RoleGuardMiddleware('admin'));
assertEq(auth.handle(new sub.RequestContext('tok', 'admin', 2)), 'OK');
assertEq(auth.handle(new sub.RequestContext('', 'admin', 2)), 'ERR_AUTH');
assertEq(auth.handle(new sub.RequestContext('tok', 'admin', 9)), 'ERR_RATE');
assertEq(auth.handle(new sub.RequestContext('tok', 'user', 2)), 'ERR_FORBIDDEN');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Short-Circuit & Reordering Invariant',
          description: 'Rejected requests short-circuit downstream handlers; reordered chain changes precedence.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
auto role = std::make_shared<RoleGuardMiddleware>("admin");
auto auth = std::make_shared<AuthMiddleware>();
role->setNext(auth);
assertEq(role->handle(RequestContext{"", "user", 1}), std::string("ERR_FORBIDDEN"));
auto auth2 = std::make_shared<AuthMiddleware>();
auth2->setNext(std::make_shared<RoleGuardMiddleware>("admin"));
assertEq(auth2->handle(RequestContext{"", "user", 1}), std::string("ERR_AUTH"));
`,
            },
            python: `
role = sub.RoleGuardMiddleware("admin")
role.setNext(sub.AuthMiddleware())
assertEq(role.handle(sub.RequestContext("", "user", 1)), "ERR_FORBIDDEN")
auth2 = sub.AuthMiddleware()
auth2.setNext(sub.RoleGuardMiddleware("admin"))
assertEq(auth2.handle(sub.RequestContext("", "user", 1)), "ERR_AUTH")
`,
            java: {
              body: `
RoleGuardMiddleware role = new RoleGuardMiddleware("admin");
role.setNext(new AuthMiddleware());
assertEq.accept(role.handle(new RequestContext("", "user", 1)), "ERR_FORBIDDEN");
AuthMiddleware auth2 = new AuthMiddleware();
auth2.setNext(new RoleGuardMiddleware("admin"));
assertEq.accept(auth2.handle(new RequestContext("", "user", 1)), "ERR_AUTH");
`,
            },
            javascript: `
const role = new sub.RoleGuardMiddleware('admin');
role.setNext(new sub.AuthMiddleware());
assertEq(role.handle(new sub.RequestContext('', 'user', 1)), 'ERR_FORBIDDEN');
const auth2 = new sub.AuthMiddleware();
auth2.setNext(new sub.RoleGuardMiddleware('admin'));
assertEq(auth2.handle(new sub.RequestContext('', 'user', 1)), 'ERR_AUTH');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP AuditHeaderMiddleware Probe',
          description: 'Inserts a new AuditHeaderMiddleware into the chain and verifies short-circuiting.',
          totalCount: 3,
          harness: {
            cpp: {
              decl: `
class AuditHeaderMiddleware : public Middleware {
public:
    int calls = 0;
    std::string handle(const RequestContext& ctx) override {
        calls++;
        return Middleware::handle(ctx);
    }
};
`,
              body: `
auto auth = std::make_shared<AuthMiddleware>();
auto audit = std::make_shared<AuditHeaderMiddleware>();
auto role = std::make_shared<RoleGuardMiddleware>("admin");
auth->setNext(audit)->setNext(role);
assertEq(auth->handle(RequestContext{"", "admin", 1}), std::string("ERR_AUTH"));
assertEq(audit->calls, 0);
assertEq(auth->handle(RequestContext{"tok", "admin", 1}), std::string("OK"));
assertEq(audit->calls, 1);
`,
            },
            python: `
class AuditHeaderMiddleware(sub.Middleware):
    def __init__(self):
        super().__init__()
        self.calls = 0
    def handle(self, ctx):
        self.calls += 1
        return super().handle(ctx)

auth = sub.AuthMiddleware()
audit = AuditHeaderMiddleware()
auth.setNext(audit).setNext(sub.RoleGuardMiddleware("admin"))
assertEq(auth.handle(sub.RequestContext("", "admin", 1)), "ERR_AUTH")
assertEq(audit.calls, 0)
assertEq(auth.handle(sub.RequestContext("tok", "admin", 1)), "OK")
assertEq(audit.calls, 1)
`,
            java: {
              decl: `
    static class AuditHeaderMiddleware extends Middleware {
        int calls = 0;
        public String handle(RequestContext ctx) { calls++; return super.handle(ctx); }
    }
`,
              body: `
AuthMiddleware auth = new AuthMiddleware();
AuditHeaderMiddleware audit = new AuditHeaderMiddleware();
auth.setNext(audit).setNext(new RoleGuardMiddleware("admin"));
assertEq.accept(auth.handle(new RequestContext("", "admin", 1)), "ERR_AUTH");
assertEq.accept(audit.calls, 0);
assertEq.accept(auth.handle(new RequestContext("tok", "admin", 1)), "OK");
assertEq.accept(audit.calls, 1);
`,
            },
            javascript: `
class AuditHeaderMiddleware extends sub.Middleware {
    constructor() { super(); this.calls = 0; }
    handle(ctx) { this.calls++; return super.handle(ctx); }
}
const auth = new sub.AuthMiddleware();
const audit = new AuditHeaderMiddleware();
auth.setNext(audit).setNext(new sub.RoleGuardMiddleware('admin'));
assertEq(auth.handle(new sub.RequestContext('', 'admin', 1)), 'ERR_AUTH');
assertEq(audit.calls, 0);
assertEq(auth.handle(new sub.RequestContext('tok', 'admin', 1)), 'OK');
assertEq(audit.calls, 1);
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
struct RequestContext { std::string token; std::string role; int rateCount; };
class ApiGateway {
public:
    std::string handle(const RequestContext& c) {
        if (c.token.empty()) return "ERR_AUTH";
        else if (c.rateCount > 5) return "ERR_RATE";
        else if (c.role != "admin") return "ERR_FORBIDDEN";
        return "OK";
    }
};
`,
      python: `class RequestContext:
    def __init__(self, token, role, rateCount): self.token = token; self.role = role; self.rateCount = rateCount
class ApiGateway:
    def handle(self, c):
        if not c.token: return "ERR_AUTH"
        elif c.rateCount > 5: return "ERR_RATE"
        elif c.role != "admin": return "ERR_FORBIDDEN"
        return "OK"
`,
      java: `class RequestContext { String token; String role; int rateCount; RequestContext(String t, String r, int c) { token=t; role=r; rateCount=c; } }
class ApiGateway {
    public String handle(RequestContext c) {
        if (c.token.isEmpty()) return "ERR_AUTH";
        else if (c.rateCount > 5) return "ERR_RATE";
        else if (!"admin".equals(c.role)) return "ERR_FORBIDDEN";
        return "OK";
    }
}
`,
      javascript: `'use strict';
class RequestContext { constructor(token, role, rateCount) { this.token = token; this.role = role; this.rateCount = rateCount; } }
class ApiGateway {
    handle(c) {
        if (!c.token) return 'ERR_AUTH';
        else if (c.rateCount > 5) return 'ERR_RATE';
        else if (c.role !== 'admin') return 'ERR_FORBIDDEN';
        return 'OK';
    }
}
module.exports = { RequestContext, ApiGateway };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

struct RequestContext {
    std::string token;
    std::string role;
    int rateCount;
};

class Middleware {
    std::shared_ptr<Middleware> next_;
public:
    virtual ~Middleware() = default;
    std::shared_ptr<Middleware> setNext(std::shared_ptr<Middleware> next) {
        next_ = std::move(next);
        return next_;
    }
    virtual std::string handle(const RequestContext& ctx) {
        if (next_) return next_->handle(ctx);
        return "OK";
    }
};

class AuthMiddleware : public Middleware {
public:
    std::string handle(const RequestContext& ctx) override {
        if (ctx.token.empty()) return "ERR_AUTH";
        return Middleware::handle(ctx);
    }
};

class RateLimitMiddleware : public Middleware {
    int maxRate_;
public:
    explicit RateLimitMiddleware(int maxRate) : maxRate_(maxRate) {}
    std::string handle(const RequestContext& ctx) override {
        if (ctx.rateCount > maxRate_) return "ERR_RATE";
        return Middleware::handle(ctx);
    }
};

class RoleGuardMiddleware : public Middleware {
    std::string requiredRole_;
public:
    explicit RoleGuardMiddleware(std::string role) : requiredRole_(std::move(role)) {}
    std::string handle(const RequestContext& ctx) override {
        if (ctx.role != requiredRole_) return "ERR_FORBIDDEN";
        return Middleware::handle(ctx);
    }
};
`,
      python: `class RequestContext:
    def __init__(self, token, role, rateCount):
        self.token = token
        self.role = role
        self.rateCount = rateCount

class Middleware:
    def __init__(self):
        self._next = None

    def setNext(self, nxt):
        self._next = nxt
        return nxt

    def handle(self, ctx):
        if self._next is not None:
            return self._next.handle(ctx)
        return "OK"

class AuthMiddleware(Middleware):
    def handle(self, ctx):
        if not ctx.token:
            return "ERR_AUTH"
        return super().handle(ctx)

class RateLimitMiddleware(Middleware):
    def __init__(self, maxRate):
        super().__init__()
        self._maxRate = maxRate

    def handle(self, ctx):
        if ctx.rateCount > self._maxRate:
            return "ERR_RATE"
        return super().handle(ctx)

class RoleGuardMiddleware(Middleware):
    def __init__(self, requiredRole):
        super().__init__()
        self._requiredRole = requiredRole

    def handle(self, ctx):
        if ctx.role != self._requiredRole:
            return "ERR_FORBIDDEN"
        return super().handle(ctx)
`,
      java: `class RequestContext {
    public final String token;
    public final String role;
    public final int rateCount;
    public RequestContext(String token, String role, int rateCount) {
        this.token = token; this.role = role; this.rateCount = rateCount;
    }
}

abstract class Middleware {
    private Middleware next;
    public Middleware setNext(Middleware next) { this.next = next; return next; }
    public String handle(RequestContext ctx) { return next != null ? next.handle(ctx) : "OK"; }
}

class AuthMiddleware extends Middleware {
    public String handle(RequestContext ctx) {
        if (ctx.token == null || ctx.token.isEmpty()) return "ERR_AUTH";
        return super.handle(ctx);
    }
}

class RateLimitMiddleware extends Middleware {
    private final int maxRate;
    public RateLimitMiddleware(int maxRate) { this.maxRate = maxRate; }
    public String handle(RequestContext ctx) {
        if (ctx.rateCount > maxRate) return "ERR_RATE";
        return super.handle(ctx);
    }
}

class RoleGuardMiddleware extends Middleware {
    private final String requiredRole;
    public RoleGuardMiddleware(String requiredRole) { this.requiredRole = requiredRole; }
    public String handle(RequestContext ctx) {
        if (!requiredRole.equals(ctx.role)) return "ERR_FORBIDDEN";
        return super.handle(ctx);
    }
}
`,
      javascript: `'use strict';
class RequestContext {
    constructor(token, role, rateCount) {
        this.token = token;
        this.role = role;
        this.rateCount = rateCount;
    }
}
class Middleware {
    constructor() { this._next = null; }
    setNext(next) { this._next = next; return next; }
    handle(ctx) { return this._next ? this._next.handle(ctx) : 'OK'; }
}
class AuthMiddleware extends Middleware {
    handle(ctx) { return !ctx.token ? 'ERR_AUTH' : super.handle(ctx); }
}
class RateLimitMiddleware extends Middleware {
    constructor(maxRate) { super(); this._maxRate = maxRate; }
    handle(ctx) { return ctx.rateCount > this._maxRate ? 'ERR_RATE' : super.handle(ctx); }
}
class RoleGuardMiddleware extends Middleware {
    constructor(requiredRole) { super(); this._requiredRole = requiredRole; }
    handle(ctx) { return ctx.role !== this._requiredRole ? 'ERR_FORBIDDEN' : super.handle(ctx); }
}
module.exports = { RequestContext, Middleware, AuthMiddleware, RateLimitMiddleware, RoleGuardMiddleware };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: public next field (BROKEN_ENCAPSULATION)
        `#include <memory>
#include <string>
struct RequestContext { std::string token; std::string role; int rateCount; };
class Middleware {
public:
    std::shared_ptr<Middleware> next;
    virtual ~Middleware() = default;
    std::shared_ptr<Middleware> setNext(std::shared_ptr<Middleware> n) { next = n; return n; }
    virtual std::string handle(const RequestContext& c) { return next ? next->handle(c) : "OK"; }
};
class AuthMiddleware : public Middleware {};
class RateLimitMiddleware : public Middleware { public: explicit RateLimitMiddleware(int) {} };
class RoleGuardMiddleware : public Middleware { public: explicit RoleGuardMiddleware(std::string) {} };
`,
        // Mutant 2: AuthMiddleware calls next BEFORE checking token (no short-circuit!)
        `#include <memory>
#include <string>
struct RequestContext { std::string token; std::string role; int rateCount; };
class Middleware {
    std::shared_ptr<Middleware> next_;
public:
    virtual ~Middleware() = default;
    std::shared_ptr<Middleware> setNext(std::shared_ptr<Middleware> n) { next_ = std::move(n); return next_; }
    virtual std::string handle(const RequestContext& c) { return next_ ? next_->handle(c) : "OK"; }
};
class AuthMiddleware : public Middleware {
public:
    std::string handle(const RequestContext& c) override {
        auto r = Middleware::handle(c);
        return c.token.empty() ? "ERR_AUTH" : r;
    }
};
class RateLimitMiddleware : public Middleware { int m; public: explicit RateLimitMiddleware(int m) : m(m) {} std::string handle(const RequestContext& c) override { return c.rateCount > m ? "ERR_RATE" : Middleware::handle(c); } };
class RoleGuardMiddleware : public Middleware { std::string r; public: explicit RoleGuardMiddleware(std::string r) : r(r) {} std::string handle(const RequestContext& c) override { return c.role != r ? "ERR_FORBIDDEN" : Middleware::handle(c); } };
`,
      ],
      python: [
        `class RequestContext:
    def __init__(self, t, r, c): self.token=t; self.role=r; self.rateCount=c
class Middleware:
    def __init__(self): self.next = None
    def setNext(self, n): self.next = n; return n
    def handle(self, c): return self.next.handle(c) if self.next else "OK"
class AuthMiddleware(Middleware): pass
class RateLimitMiddleware(Middleware):
    def __init__(self, m): super().__init__()
class RoleGuardMiddleware(Middleware):
    def __init__(self, r): super().__init__()
`,
        `class RequestContext:
    def __init__(self, t, r, c): self.token=t; self.role=r; self.rateCount=c
class Middleware:
    def __init__(self): self._next = None
    def setNext(self, n): self._next = n; return n
    def handle(self, c): return self._next.handle(c) if self._next else "OK"
class AuthMiddleware(Middleware):
    def handle(self, c):
        r = super().handle(c)
        return "ERR_AUTH" if not c.token else r
class RateLimitMiddleware(Middleware):
    def __init__(self, m): super().__init__(); self._m = m
    def handle(self, c): return "ERR_RATE" if c.rateCount > self._m else super().handle(c)
class RoleGuardMiddleware(Middleware):
    def __init__(self, r): super().__init__(); self._r = r
    def handle(self, c): return "ERR_FORBIDDEN" if c.role != self._r else super().handle(c)
`,
      ],
      java: [
        `class RequestContext { public String token, role; public int rateCount; RequestContext(String t, String r, int c) { token=t; role=r; rateCount=c; } }
abstract class Middleware {
    public Middleware next;
    public Middleware setNext(Middleware n) { next = n; return n; }
    public String handle(RequestContext c) { return next != null ? next.handle(c) : "OK"; }
}
class AuthMiddleware extends Middleware {}
class RateLimitMiddleware extends Middleware { public RateLimitMiddleware(int m) {} }
class RoleGuardMiddleware extends Middleware { public RoleGuardMiddleware(String r) {} }
`,
        `class RequestContext { public String token, role; public int rateCount; RequestContext(String t, String r, int c) { token=t; role=r; rateCount=c; } }
abstract class Middleware {
    private Middleware next;
    public Middleware setNext(Middleware n) { next = n; return n; }
    public String handle(RequestContext c) { return next != null ? next.handle(c) : "OK"; }
}
class AuthMiddleware extends Middleware {
    public String handle(RequestContext c) {
        String r = super.handle(c);
        return c.token.isEmpty() ? "ERR_AUTH" : r;
    }
}
class RateLimitMiddleware extends Middleware { int m; public RateLimitMiddleware(int m) { this.m = m; } public String handle(RequestContext c) { return c.rateCount > m ? "ERR_RATE" : super.handle(c); } }
class RoleGuardMiddleware extends Middleware { String r; public RoleGuardMiddleware(String r) { this.r = r; } public String handle(RequestContext c) { return !r.equals(c.role) ? "ERR_FORBIDDEN" : super.handle(c); } }
`,
      ],
      javascript: [
        `'use strict';
class RequestContext { constructor(t, r, c) { this.token=t; this.role=r; this.rateCount=c; } }
class Middleware {
    constructor() { this.next = null; }
    setNext(n) { this.next = n; return n; }
    handle(c) { return this.next ? this.next.handle(c) : 'OK'; }
}
class AuthMiddleware extends Middleware {}
class RateLimitMiddleware extends Middleware {}
class RoleGuardMiddleware extends Middleware {}
module.exports = { RequestContext, Middleware, AuthMiddleware, RateLimitMiddleware, RoleGuardMiddleware };
`,
        `'use strict';
class RequestContext { constructor(t, r, c) { this.token=t; this.role=r; this.rateCount=c; } }
class Middleware {
    constructor() { this._next = null; }
    setNext(n) { this._next = n; return n; }
    handle(c) { return this._next ? this._next.handle(c) : 'OK'; }
}
class AuthMiddleware extends Middleware {
    handle(c) { const r = super.handle(c); return !c.token ? 'ERR_AUTH' : r; }
}
class RateLimitMiddleware extends Middleware {
    constructor(m) { super(); this._m = m; }
    handle(c) { return c.rateCount > this._m ? 'ERR_RATE' : super.handle(c); }
}
class RoleGuardMiddleware extends Middleware {
    constructor(r) { super(); this._r = r; }
    handle(c) { return c.role !== this._r ? 'ERR_FORBIDDEN' : super.handle(c); }
}
module.exports = { RequestContext, Middleware, AuthMiddleware, RateLimitMiddleware, RoleGuardMiddleware };
`,
      ],
    },
    editorial: {
      vi: 'Chain of Responsibility cho phép ghép nối, đảo thứ tự và ngắn mạch các middleware độc lập mà không sửa mã nguồn lẫn nhau.',
      en: 'Chain of Responsibility links independent `Middleware` handlers with short-circuiting and arbitrary ordering.',
    },
  },

  {
    slug: '15-circuit-breaker-resilience',
    title: 'Circuit Breaker: Bộ ngắt mạch bảo vệ dịch vụ thượng nguồn',
    difficulty: 'hard',
    tags: ['design-pattern', 'resilience', 'state', 'circuit-breaker'],
    statement: {
      vi: 'Lớp `CircuitBreaker` hiện đang viết bằng một khối `if/else` khổng lồ dựa trên chuỗi `state`, dễ sai sót khi chuyển từ `OPEN -> HALF_OPEN -> OPEN` hoặc `CLOSED`. Hãy tái cấu trúc theo **State + Circuit Breaker**:\n- `UpstreamService` interface: `call(payload)` trả `"OK:<payload>"` hoặc ném lỗi/trả `"ERR"` (quy ước ném exception hoặc trả chuỗi bắt đầu bằng `"ERR"` khi upstream lỗi).\n- `BreakerState` interface: `name()`, `execute(breaker, payload, nowMs)`.\n- Các trạng thái: `ClosedState` (`"CLOSED"`), `OpenState` (`"OPEN"`), `HalfOpenState` (`"HALF_OPEN"`).\n- `CircuitBreaker(upstream, failureThreshold, cooldownMs)`: đóng gói trạng thái & bộ đếm, cung cấp `execute(payload, nowMs)` và `stateName()`:\n  1. Ở `CLOSED`: gọi `upstream.call(payload)`. Nếu lỗi (`ERR` hoặc exception), tăng `failures`; khi `failures >= failureThreshold`, chuyển sang `OPEN` tại `nowMs` và trả `"UPSTREAM_ERROR"`. Nếu thành công, reset `failures = 0`.\n  2. Ở `OPEN`: nếu `nowMs - openedAt < cooldownMs`, KHÔNG gọi upstream và trả `"CIRCUIT_OPEN"`. Khi `nowMs - openedAt >= cooldownMs`, chuyển sang `HALF_OPEN` và thực thi probe ngay.\n  3. Ở `HALF_OPEN`: gọi `upstream.call(payload)`; thành công -> reset `failures = 0`, chuyển sang `CLOSED`; thất bại -> chuyển lại `OPEN` với `openedAt = nowMs` mới.',
      en: 'Refactor `CircuitBreaker` to **State + Resilience**: `UpstreamService` (`call(payload)`), `BreakerState` (`ClosedState`, `OpenState`, `HalfOpenState`), and encapsulated `CircuitBreaker(upstream, failureThreshold, cooldownMs)` implementing `execute(payload, nowMs)` and `stateName()`.',
    },
    samples: [{ input: { threshold: 2, cooldownMs: 1000 }, expected: ['UPSTREAM_ERROR', 'CIRCUIT_OPEN', 'OK:ping'] }],
    testcases: [
      { id: 'case-01', input: { threshold: 2, cooldownMs: 1000 }, expected: 'CLOSED->OPEN->HALF_OPEN->CLOSED', hidden: false },
      { id: 'case-02', input: { halfOpenFailReopens: true }, expected: 'OPEN_FOR_FULL_COOLDOWN', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'circuit-breaker-resilience',
      patternName: 'Circuit Breaker (State)',
      patternFamily: 'resilience',
      antiPattern: { name: 'Monolithic Breaker Conditional', smell: 'Single execute() switches on string state with subtle cooldown bugs' },
      umlGraph: {
        nodes: [
          { id: 'UpstreamService', label: 'UpstreamService', stereotype: 'interface' },
          { id: 'BreakerState', label: 'BreakerState', stereotype: 'interface' },
          { id: 'ClosedState', label: 'ClosedState' },
          { id: 'OpenState', label: 'OpenState' },
          { id: 'HalfOpenState', label: 'HalfOpenState' },
          { id: 'CircuitBreaker', label: 'CircuitBreaker' },
        ],
        edges: [
          { from: 'ClosedState', to: 'BreakerState', kind: 'implements' },
          { from: 'OpenState', to: 'BreakerState', kind: 'implements' },
          { from: 'HalfOpenState', to: 'BreakerState', kind: 'implements' },
          { from: 'CircuitBreaker', to: 'BreakerState', kind: 'owns' },
          { from: 'CircuitBreaker', to: 'UpstreamService', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Caller', to: 'CircuitBreaker', message: 'execute(payload, nowMs)' },
        { step: 2, from: 'CircuitBreaker', to: 'BreakerState', message: 'execute(this, payload, nowMs)' },
        { step: 3, from: 'BreakerState', to: 'UpstreamService', message: 'call(payload) unless short-circuited' },
      ],
      tradeoffs: {
        pros: ['Separates Closed, Open, and Half-Open recovery transitions cleanly', 'Prevents cascading retries against degraded upstreams'],
        cons: ['Requires careful clock/timestamp injection for deterministic testing'],
        whenToUse: 'At unstable remote service boundaries to fail fast and recover gracefully.',
      },
      structuralRules: [
        {
          id: 'declare-breaker-types',
          kind: 'require_declarations',
          abstractOrInterface: ['UpstreamService', 'BreakerState'],
          classes: ['UpstreamService', 'BreakerState', 'ClosedState', 'OpenState', 'HalfOpenState', 'CircuitBreaker'],
          methods: [
            { name: 'call', owner: 'UpstreamService' },
            { name: 'execute', owner: 'CircuitBreaker' },
            { name: 'stateName', owner: 'CircuitBreaker' },
          ],
          minInterfaces: 2,
        },
        { id: 'no-state-switch-in-breaker', kind: 'forbid_type_dispatch', targets: ['CircuitBreaker'] },
        {
          id: 'breaker-delegates-state-and-upstream',
          kind: 'require_delegation',
          fromClasses: ['CircuitBreaker'],
          collaboratorTypes: ['BreakerState', 'UpstreamService'],
          delegatedMethods: ['execute', 'call', 'name'],
          minSubclasses: [{ base: 'BreakerState', count: 3 }],
        },
        {
          id: 'encapsulate-breaker',
          kind: 'require_encapsulation',
          classesToCheck: ['CircuitBreaker'],
          requirePrivateFields: true,
          forbiddenPublicFields: ['state', 'failures', 'openedAt'],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Closed -> Open -> HalfOpen -> Closed Parity',
          description: 'Trips after threshold failures and recovers after cooldown.',
          totalCount: 4,
          driver: {
            cpp: {
              decl: `
class MockUpstreamA : public UpstreamService {
public:
    bool fail = false;
    int calls = 0;
    std::string call(const std::string& p) override {
        calls++;
        return fail ? "ERR_TIMEOUT" : ("OK:" + p);
    }
};
`,
              body: `
auto up = std::make_shared<MockUpstreamA>();
CircuitBreaker cb(up, 2, 1000);
assertEq(cb.execute("a", 100), std::string("OK:a"));
up->fail = true;
assertEq(cb.execute("b", 200), std::string("UPSTREAM_ERROR"));
assertEq(cb.execute("c", 300), std::string("UPSTREAM_ERROR"));
assertEq(cb.stateName(), std::string("OPEN"));
up->fail = false;
assertEq(cb.execute("d", 1300), std::string("OK:d"));
check(cb.stateName() == "CLOSED");
`,
            },
            python: `
class MockUpstreamA(sub.UpstreamService):
    def __init__(self):
        self.fail = False
        self.calls = 0
    def call(self, p):
        self.calls += 1
        return "ERR_TIMEOUT" if self.fail else f"OK:{p}"

up = MockUpstreamA()
cb = sub.CircuitBreaker(up, 2, 1000)
assertEq(cb.execute("a", 100), "OK:a")
up.fail = True
assertEq(cb.execute("b", 200), "UPSTREAM_ERROR")
assertEq(cb.execute("c", 300), "UPSTREAM_ERROR")
assertEq(cb.stateName(), "OPEN")
up.fail = False
assertEq(cb.execute("d", 1300), "OK:d")
check(cb.stateName() == "CLOSED")
`,
            java: {
              decl: `
    static class MockUpstreamA implements UpstreamService {
        boolean fail = false;
        int calls = 0;
        public String call(String p) { calls++; return fail ? "ERR_TIMEOUT" : ("OK:" + p); }
    }
`,
              body: `
MockUpstreamA up = new MockUpstreamA();
CircuitBreaker cb = new CircuitBreaker(up, 2, 1000);
assertEq.accept(cb.execute("a", 100), "OK:a");
up.fail = true;
assertEq.accept(cb.execute("b", 200), "UPSTREAM_ERROR");
assertEq.accept(cb.execute("c", 300), "UPSTREAM_ERROR");
assertEq.accept(cb.stateName(), "OPEN");
up.fail = false;
assertEq.accept(cb.execute("d", 1300), "OK:d");
check.accept("CLOSED".equals(cb.stateName()));
`,
            },
            javascript: `
class MockUpstreamA extends sub.UpstreamService {
    constructor() { super(); this.fail = false; this.calls = 0; }
    call(p) { this.calls++; return this.fail ? 'ERR_TIMEOUT' : \`OK:\${p}\`; }
}
const up = new MockUpstreamA();
const cb = new sub.CircuitBreaker(up, 2, 1000);
assertEq(cb.execute('a', 100), 'OK:a');
up.fail = true;
assertEq(cb.execute('b', 200), 'UPSTREAM_ERROR');
assertEq(cb.execute('c', 300), 'UPSTREAM_ERROR');
assertEq(cb.stateName(), 'OPEN');
up.fail = false;
assertEq(cb.execute('d', 1300), 'OK:d');
check(cb.stateName() === 'CLOSED');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Short-Circuit & Half-Open Re-Trip Invariant',
          description: 'OPEN makes 0 upstream calls before cooldown; failed HALF_OPEN probe resets full cooldown.',
          totalCount: 4,
          driver: {
            cpp: {
              decl: `
class MockUpstreamB : public UpstreamService {
public:
    bool fail = true;
    int calls = 0;
    std::string call(const std::string& p) override {
        calls++;
        return fail ? "ERR_503" : ("OK:" + p);
    }
};
`,
              body: `
auto up = std::make_shared<MockUpstreamB>();
CircuitBreaker cb(up, 2, 1000);
cb.execute("1", 100);
cb.execute("2", 200);
int callsAtOpen = up->calls;
assertEq(cb.execute("3", 500), std::string("CIRCUIT_OPEN"));
assertEq(up->calls, callsAtOpen);
// Probe at 1200 fails -> re-opens with openedAt=1200
assertEq(cb.execute("4", 1200), std::string("UPSTREAM_ERROR"));
assertEq(cb.stateName(), std::string("OPEN"));
assertEq(cb.execute("5", 1700), std::string("CIRCUIT_OPEN"));
`,
            },
            python: `
class MockUpstreamB(sub.UpstreamService):
    def __init__(self):
        self.fail = True
        self.calls = 0
    def call(self, p):
        self.calls += 1
        return "ERR_503" if self.fail else f"OK:{p}"

up = MockUpstreamB()
cb = sub.CircuitBreaker(up, 2, 1000)
cb.execute("1", 100)
cb.execute("2", 200)
calls_at_open = up.calls
assertEq(cb.execute("3", 500), "CIRCUIT_OPEN")
assertEq(up.calls, calls_at_open)
assertEq(cb.execute("4", 1200), "UPSTREAM_ERROR")
assertEq(cb.stateName(), "OPEN")
assertEq(cb.execute("5", 1700), "CIRCUIT_OPEN")
`,
            java: {
              decl: `
    static class MockUpstreamB implements UpstreamService {
        boolean fail = true;
        int calls = 0;
        public String call(String p) { calls++; return fail ? "ERR_503" : ("OK:" + p); }
    }
`,
              body: `
MockUpstreamB up = new MockUpstreamB();
CircuitBreaker cb = new CircuitBreaker(up, 2, 1000);
cb.execute("1", 100);
cb.execute("2", 200);
int callsAtOpen = up.calls;
assertEq.accept(cb.execute("3", 500), "CIRCUIT_OPEN");
assertEq.accept(up.calls, callsAtOpen);
assertEq.accept(cb.execute("4", 1200), "UPSTREAM_ERROR");
assertEq.accept(cb.stateName(), "OPEN");
assertEq.accept(cb.execute("5", 1700), "CIRCUIT_OPEN");
`,
            },
            javascript: `
class MockUpstreamB extends sub.UpstreamService {
    constructor() { super(); this.fail = true; this.calls = 0; }
    call(p) { this.calls++; return this.fail ? 'ERR_503' : \`OK:\${p}\`; }
}
const up = new MockUpstreamB();
const cb = new sub.CircuitBreaker(up, 2, 1000);
cb.execute('1', 100);
cb.execute('2', 200);
const callsAtOpen = up.calls;
assertEq(cb.execute('3', 500), 'CIRCUIT_OPEN');
assertEq(up.calls, callsAtOpen);
assertEq(cb.execute('4', 1200), 'UPSTREAM_ERROR');
assertEq(cb.stateName(), 'OPEN');
assertEq(cb.execute('5', 1700), 'CIRCUIT_OPEN');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP FlakyUpstream Resilience Probe',
          description: 'Plugs a brand-new FlakyUpstream into CircuitBreaker and verifies full lifecycle recovery.',
          totalCount: 3,
          harness: {
            cpp: {
              decl: `
class FlakyUpstream : public UpstreamService {
    int step_ = 0;
public:
    std::string call(const std::string& p) override {
        step_++;
        if (step_ <= 2) throw std::runtime_error("boom");
        return "OK:" + p;
    }
};
`,
              body: `
CircuitBreaker cb(std::make_shared<FlakyUpstream>(), 1, 500);
assertEq(cb.execute("x", 0), std::string("UPSTREAM_ERROR"));
assertEq(cb.execute("y", 200), std::string("CIRCUIT_OPEN"));
assertEq(cb.execute("z", 500), std::string("UPSTREAM_ERROR"));
assertEq(cb.execute("ok", 1000), std::string("OK:ok"));
check(cb.stateName() == "CLOSED");
`,
            },
            python: `
class FlakyUpstream(sub.UpstreamService):
    def __init__(self): self._step = 0
    def call(self, p):
        self._step += 1
        if self._step <= 2:
            raise RuntimeError("boom")
        return f"OK:{p}"

cb = sub.CircuitBreaker(FlakyUpstream(), 1, 500)
assertEq(cb.execute("x", 0), "UPSTREAM_ERROR")
assertEq(cb.execute("y", 200), "CIRCUIT_OPEN")
assertEq(cb.execute("z", 500), "UPSTREAM_ERROR")
assertEq(cb.execute("ok", 1000), "OK:ok")
check(cb.stateName() == "CLOSED")
`,
            java: {
              decl: `
    static class FlakyUpstream implements UpstreamService {
        private int step = 0;
        public String call(String p) {
            step++;
            if (step <= 2) throw new RuntimeException("boom");
            return "OK:" + p;
        }
    }
`,
              body: `
CircuitBreaker cb = new CircuitBreaker(new FlakyUpstream(), 1, 500);
assertEq.accept(cb.execute("x", 0), "UPSTREAM_ERROR");
assertEq.accept(cb.execute("y", 200), "CIRCUIT_OPEN");
assertEq.accept(cb.execute("z", 500), "UPSTREAM_ERROR");
assertEq.accept(cb.execute("ok", 1000), "OK:ok");
check.accept("CLOSED".equals(cb.stateName()));
`,
            },
            javascript: `
class FlakyUpstream extends sub.UpstreamService {
    constructor() { super(); this._step = 0; }
    call(p) {
        this._step++;
        if (this._step <= 2) throw new Error('boom');
        return \`OK:\${p}\`;
    }
}
const cb = new sub.CircuitBreaker(new FlakyUpstream(), 1, 500);
assertEq(cb.execute('x', 0), 'UPSTREAM_ERROR');
assertEq(cb.execute('y', 200), 'CIRCUIT_OPEN');
assertEq(cb.execute('z', 500), 'UPSTREAM_ERROR');
assertEq(cb.execute('ok', 1000), 'OK:ok');
check(cb.stateName() === 'CLOSED');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class CircuitBreaker {
public:
    std::string state = "CLOSED";
    int failures = 0;
    long long openedAt = 0;
    std::string execute(const std::string& p, long long nowMs) {
        if (state == "OPEN") return "CIRCUIT_OPEN";
        else if (state == "HALF_OPEN") return "OK:" + p;
        return "OK:" + p;
    }
};
`,
      python: `class CircuitBreaker:
    def __init__(self): self.state = "CLOSED"; self.failures = 0; self.openedAt = 0
    def execute(self, p, nowMs):
        if self.state == "OPEN": return "CIRCUIT_OPEN"
        elif self.state == "HALF_OPEN": return f"OK:{p}"
        return f"OK:{p}"
`,
      java: `class CircuitBreaker {
    public String state = "CLOSED";
    public int failures = 0;
    public long openedAt = 0;
    public String execute(String p, long nowMs) {
        if ("OPEN".equals(state)) return "CIRCUIT_OPEN";
        else if ("HALF_OPEN".equals(state)) return "OK:" + p;
        return "OK:" + p;
    }
}
`,
      javascript: `'use strict';
class CircuitBreaker {
    constructor() { this.state = 'CLOSED'; this.failures = 0; this.openedAt = 0; }
    execute(p) {
        if (this.state === 'OPEN') return 'CIRCUIT_OPEN';
        else if (this.state === 'HALF_OPEN') return \`OK:\${p}\`;
        return \`OK:\${p}\`;
    }
}
module.exports = { CircuitBreaker };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <stdexcept>
#include <string>

class UpstreamService {
public:
    virtual ~UpstreamService() = default;
    virtual std::string call(const std::string& payload) = 0;
};

class CircuitBreaker;

class BreakerState {
public:
    virtual ~BreakerState() = default;
    virtual std::string name() const = 0;
    virtual std::string execute(CircuitBreaker& breaker, const std::string& payload, long long nowMs) = 0;
};

class CircuitBreaker {
    std::shared_ptr<UpstreamService> upstream_;
    int threshold_;
    long long cooldownMs_;
    int failures_ = 0;
    long long openedAt_ = 0;
    std::shared_ptr<BreakerState> state_;
public:
    CircuitBreaker(std::shared_ptr<UpstreamService> upstream, int threshold, long long cooldownMs);
    void setState(std::shared_ptr<BreakerState> s) { state_ = std::move(s); }
    std::string stateName() const { return state_->name(); }
    std::string execute(const std::string& payload, long long nowMs) { return state_->execute(*this, payload, nowMs); }
    int threshold() const { return threshold_; }
    long long cooldownMs() const { return cooldownMs_; }
    int failures() const { return failures_; }
    void resetFailures() { failures_ = 0; }
    int incFailures() { return ++failures_; }
    long long openedAt() const { return openedAt_; }
    void markOpened(long long nowMs) { openedAt_ = nowMs; }
    std::string invokeUpstream(const std::string& payload, bool& ok) {
        try {
            std::string res = upstream_->call(payload);
            ok = res.rfind("ERR", 0) != 0;
            return ok ? res : "UPSTREAM_ERROR";
        } catch (...) {
            ok = false;
            return "UPSTREAM_ERROR";
        }
    }
};

class ClosedState;

class HalfOpenState : public BreakerState {
public:
    std::string name() const override { return "HALF_OPEN"; }
    std::string execute(CircuitBreaker& breaker, const std::string& payload, long long nowMs) override;
};

class OpenState : public BreakerState {
public:
    std::string name() const override { return "OPEN"; }
    std::string execute(CircuitBreaker& breaker, const std::string& payload, long long nowMs) override {
        if (nowMs - breaker.openedAt() < breaker.cooldownMs()) return "CIRCUIT_OPEN";
        auto half = std::make_shared<HalfOpenState>();
        breaker.setState(half);
        return half->execute(breaker, payload, nowMs);
    }
};

class ClosedState : public BreakerState {
public:
    std::string name() const override { return "CLOSED"; }
    std::string execute(CircuitBreaker& breaker, const std::string& payload, long long nowMs) override {
        bool ok = false;
        std::string res = breaker.invokeUpstream(payload, ok);
        if (ok) {
            breaker.resetFailures();
            return res;
        }
        if (breaker.incFailures() >= breaker.threshold()) {
            breaker.markOpened(nowMs);
            breaker.setState(std::make_shared<OpenState>());
        }
        return "UPSTREAM_ERROR";
    }
};

inline std::string HalfOpenState::execute(CircuitBreaker& breaker, const std::string& payload, long long nowMs) {
    bool ok = false;
    std::string res = breaker.invokeUpstream(payload, ok);
    if (ok) {
        breaker.resetFailures();
        breaker.setState(std::make_shared<ClosedState>());
        return res;
    }
    breaker.markOpened(nowMs);
    breaker.setState(std::make_shared<OpenState>());
    return "UPSTREAM_ERROR";
}

inline CircuitBreaker::CircuitBreaker(std::shared_ptr<UpstreamService> upstream, int threshold, long long cooldownMs)
    : upstream_(std::move(upstream)), threshold_(threshold), cooldownMs_(cooldownMs), state_(std::make_shared<ClosedState>()) {}
`,
      python: `from abc import ABC, abstractmethod

class UpstreamService(ABC):
    @abstractmethod
    def call(self, payload): raise NotImplementedError

class BreakerState(ABC):
    @abstractmethod
    def name(self): raise NotImplementedError
    @abstractmethod
    def execute(self, breaker, payload, nowMs): raise NotImplementedError

class HalfOpenState(BreakerState):
    def name(self): return "HALF_OPEN"
    def execute(self, breaker, payload, nowMs):
        ok, res = breaker.invokeUpstream(payload)
        if ok:
            breaker.resetFailures()
            breaker.setState(ClosedState())
            return res
        breaker.markOpened(nowMs)
        breaker.setState(OpenState())
        return "UPSTREAM_ERROR"

class OpenState(BreakerState):
    def name(self): return "OPEN"
    def execute(self, breaker, payload, nowMs):
        if nowMs - breaker.openedAt() < breaker.cooldownMs():
            return "CIRCUIT_OPEN"
        half = HalfOpenState()
        breaker.setState(half)
        return half.execute(breaker, payload, nowMs)

class ClosedState(BreakerState):
    def name(self): return "CLOSED"
    def execute(self, breaker, payload, nowMs):
        ok, res = breaker.invokeUpstream(payload)
        if ok:
            breaker.resetFailures()
            return res
        if breaker.incFailures() >= breaker.threshold():
            breaker.markOpened(nowMs)
            breaker.setState(OpenState())
        return "UPSTREAM_ERROR"

class CircuitBreaker:
    def __init__(self, upstream, threshold, cooldownMs):
        self._upstream = upstream
        self._threshold = threshold
        self._cooldownMs = cooldownMs
        self._failures = 0
        self._openedAt = 0
        self._state = ClosedState()

    def setState(self, s): self._state = s
    def stateName(self): return self._state.name()
    def threshold(self): return self._threshold
    def cooldownMs(self): return self._cooldownMs
    def resetFailures(self): self._failures = 0
    def incFailures(self): self._failures += 1; return self._failures
    def openedAt(self): return self._openedAt
    def markOpened(self, nowMs): self._openedAt = nowMs

    def invokeUpstream(self, payload):
        try:
            res = self._upstream.call(payload)
            if isinstance(res, str) and res.startswith("ERR"):
                return False, "UPSTREAM_ERROR"
            return True, res
        except Exception:
            return False, "UPSTREAM_ERROR"

    def execute(self, payload, nowMs):
        return self._state.execute(self, payload, nowMs)
`,
      java: `interface UpstreamService {
    String call(String payload);
}

interface BreakerState {
    String name();
    String execute(CircuitBreaker breaker, String payload, long nowMs);
}

class HalfOpenState implements BreakerState {
    public String name() { return "HALF_OPEN"; }
    public String execute(CircuitBreaker breaker, String payload, long nowMs) {
        String res = breaker.invokeUpstream(payload);
        if (!"UPSTREAM_ERROR".equals(res)) {
            breaker.resetFailures();
            breaker.setState(new ClosedState());
            return res;
        }
        breaker.markOpened(nowMs);
        breaker.setState(new OpenState());
        return "UPSTREAM_ERROR";
    }
}

class OpenState implements BreakerState {
    public String name() { return "OPEN"; }
    public String execute(CircuitBreaker breaker, String payload, long nowMs) {
        if (nowMs - breaker.openedAt() < breaker.cooldownMs()) return "CIRCUIT_OPEN";
        BreakerState half = new HalfOpenState();
        breaker.setState(half);
        return half.execute(breaker, payload, nowMs);
    }
}

class ClosedState implements BreakerState {
    public String name() { return "CLOSED"; }
    public String execute(CircuitBreaker breaker, String payload, long nowMs) {
        String res = breaker.invokeUpstream(payload);
        if (!"UPSTREAM_ERROR".equals(res)) {
            breaker.resetFailures();
            return res;
        }
        if (breaker.incFailures() >= breaker.threshold()) {
            breaker.markOpened(nowMs);
            breaker.setState(new OpenState());
        }
        return "UPSTREAM_ERROR";
    }
}

class CircuitBreaker {
    private final UpstreamService upstream;
    private final int threshold;
    private final long cooldownMs;
    private int failures = 0;
    private long openedAt = 0;
    private BreakerState state = new ClosedState();

    public CircuitBreaker(UpstreamService upstream, int threshold, long cooldownMs) {
        this.upstream = upstream; this.threshold = threshold; this.cooldownMs = cooldownMs;
    }
    public void setState(BreakerState s) { this.state = s; }
    public String stateName() { return state.name(); }
    public int threshold() { return threshold; }
    public long cooldownMs() { return cooldownMs; }
    public void resetFailures() { failures = 0; }
    public int incFailures() { return ++failures; }
    public long openedAt() { return openedAt; }
    public void markOpened(long nowMs) { openedAt = nowMs; }
    public String invokeUpstream(String payload) {
        try {
            String res = upstream.call(payload);
            return (res != null && res.startsWith("ERR")) ? "UPSTREAM_ERROR" : res;
        } catch (RuntimeException e) {
            return "UPSTREAM_ERROR";
        }
    }
    public String execute(String payload, long nowMs) { return state.execute(this, payload, nowMs); }
}
`,
      javascript: `'use strict';
class UpstreamService {
    call() { throw new Error('Abstract'); }
}
class BreakerState {
    name() { throw new Error('Abstract'); }
    execute() { throw new Error('Abstract'); }
}
class HalfOpenState extends BreakerState {
    name() { return 'HALF_OPEN'; }
    execute(breaker, payload, nowMs) {
        const [ok, res] = breaker.invokeUpstream(payload);
        if (ok) {
            breaker.resetFailures();
            breaker.setState(new ClosedState());
            return res;
        }
        breaker.markOpened(nowMs);
        breaker.setState(new OpenState());
        return 'UPSTREAM_ERROR';
    }
}
class OpenState extends BreakerState {
    name() { return 'OPEN'; }
    execute(breaker, payload, nowMs) {
        if (nowMs - breaker.openedAt() < breaker.cooldownMs()) return 'CIRCUIT_OPEN';
        const half = new HalfOpenState();
        breaker.setState(half);
        return half.execute(breaker, payload, nowMs);
    }
}
class ClosedState extends BreakerState {
    name() { return 'CLOSED'; }
    execute(breaker, payload, nowMs) {
        const [ok, res] = breaker.invokeUpstream(payload);
        if (ok) {
            breaker.resetFailures();
            return res;
        }
        if (breaker.incFailures() >= breaker.threshold()) {
            breaker.markOpened(nowMs);
            breaker.setState(new OpenState());
        }
        return 'UPSTREAM_ERROR';
    }
}
class CircuitBreaker {
    constructor(upstream, threshold, cooldownMs) {
        this._upstream = upstream;
        this._threshold = threshold;
        this._cooldownMs = cooldownMs;
        this._failures = 0;
        this._openedAt = 0;
        this._state = new ClosedState();
    }
    setState(s) { this._state = s; }
    stateName() { return this._state.name(); }
    threshold() { return this._threshold; }
    cooldownMs() { return this._cooldownMs; }
    resetFailures() { this._failures = 0; }
    incFailures() { return ++this._failures; }
    openedAt() { return this._openedAt; }
    markOpened(nowMs) { this._openedAt = nowMs; }
    invokeUpstream(payload) {
        try {
            const res = this._upstream.call(payload);
            if (typeof res === 'string' && res.startsWith('ERR')) return [false, 'UPSTREAM_ERROR'];
            return [true, res];
        } catch {
            return [false, 'UPSTREAM_ERROR'];
        }
    }
    execute(payload, nowMs) { return this._state.execute(this, payload, nowMs); }
}
module.exports = { UpstreamService, BreakerState, ClosedState, OpenState, HalfOpenState, CircuitBreaker };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: String state switch inside CircuitBreaker
        `#include <memory>
#include <string>
class UpstreamService { public: virtual ~UpstreamService() = default; virtual std::string call(const std::string&) = 0; };
class BreakerState { public: virtual ~BreakerState() = default; virtual std::string name() const = 0; virtual std::string execute(class CircuitBreaker&, const std::string&, long long) = 0; };
class ClosedState : public BreakerState { public: std::string name() const override { return "CLOSED"; } std::string execute(CircuitBreaker&, const std::string& p, long long) override { return p; } };
class OpenState : public BreakerState { public: std::string name() const override { return "OPEN"; } std::string execute(CircuitBreaker&, const std::string&, long long) override { return "CIRCUIT_OPEN"; } };
class HalfOpenState : public BreakerState { public: std::string name() const override { return "HALF_OPEN"; } std::string execute(CircuitBreaker&, const std::string& p, long long) override { return p; } };
class CircuitBreaker {
    std::shared_ptr<UpstreamService> u_;
    std::shared_ptr<BreakerState> s_ = std::make_shared<ClosedState>();
public:
    CircuitBreaker(std::shared_ptr<UpstreamService> u, int, long long) : u_(std::move(u)) {}
    std::string stateName() const { return s_->name(); }
    std::string execute(const std::string& p, long long nowMs) {
        if (s_->name() == "OPEN") return "CIRCUIT_OPEN";
        else if (s_->name() == "HALF_OPEN") return u_->call(p);
        return u_->call(p);
    }
};
`,
        // Mutant 2: HalfOpenState fails to update openedAt on failed probe (fails Phase B)
        `#include <memory>
#include <string>
class UpstreamService { public: virtual ~UpstreamService() = default; virtual std::string call(const std::string&) = 0; };
class CircuitBreaker;
class BreakerState { public: virtual ~BreakerState() = default; virtual std::string name() const = 0; virtual std::string execute(CircuitBreaker&, const std::string&, long long) = 0; };
class CircuitBreaker {
    std::shared_ptr<UpstreamService> u_; int t_; long long c_; int f_ = 0; long long o_ = 0; std::shared_ptr<BreakerState> s_;
public:
    CircuitBreaker(std::shared_ptr<UpstreamService> u, int t, long long c);
    void setState(std::shared_ptr<BreakerState> s) { s_ = std::move(s); }
    std::string stateName() const { return s_->name(); }
    std::string execute(const std::string& p, long long n) { return s_->execute(*this, p, n); }
    int threshold() const { return t_; }
    long long cooldownMs() const { return c_; }
    void resetFailures() { f_ = 0; }
    int incFailures() { return ++f_; }
    long long openedAt() const { return o_; }
    void markOpened(long long n) { o_ = n; }
    std::string invokeUpstream(const std::string& p, bool& ok) {
        try { auto r = u_->call(p); ok = r.rfind("ERR", 0) != 0; return ok ? r : "UPSTREAM_ERROR"; }
        catch (...) { ok = false; return "UPSTREAM_ERROR"; }
    }
};
class HalfOpenState : public BreakerState { public: std::string name() const override { return "HALF_OPEN"; } std::string execute(CircuitBreaker& b, const std::string& p, long long n) override; };
class OpenState : public BreakerState {
public:
    std::string name() const override { return "OPEN"; }
    std::string execute(CircuitBreaker& b, const std::string& p, long long n) override {
        if (n - b.openedAt() < b.cooldownMs()) return "CIRCUIT_OPEN";
        auto h = std::make_shared<HalfOpenState>(); b.setState(h); return h->execute(b, p, n);
    }
};
class ClosedState : public BreakerState {
public:
    std::string name() const override { return "CLOSED"; }
    std::string execute(CircuitBreaker& b, const std::string& p, long long n) override {
        bool ok = false; auto r = b.invokeUpstream(p, ok);
        if (ok) { b.resetFailures(); return r; }
        if (b.incFailures() >= b.threshold()) { b.markOpened(n); b.setState(std::make_shared<OpenState>()); }
        return "UPSTREAM_ERROR";
    }
};
inline std::string HalfOpenState::execute(CircuitBreaker& b, const std::string& p, long long) {
    bool ok = false; auto r = b.invokeUpstream(p, ok);
    if (ok) { b.resetFailures(); b.setState(std::make_shared<ClosedState>()); return r; }
    b.setState(std::make_shared<OpenState>());
    return "UPSTREAM_ERROR";
}
inline CircuitBreaker::CircuitBreaker(std::shared_ptr<UpstreamService> u, int t, long long c) : u_(std::move(u)), t_(t), c_(c), s_(std::make_shared<ClosedState>()) {}
`,
      ],
      python: [
        `from abc import ABC
class UpstreamService(ABC):
    def call(self, p): raise NotImplementedError
class BreakerState(ABC):
    def name(self): raise NotImplementedError
class ClosedState(BreakerState):
    def name(self): return "CLOSED"
class OpenState(BreakerState):
    def name(self): return "OPEN"
class HalfOpenState(BreakerState):
    def name(self): return "HALF_OPEN"
class CircuitBreaker:
    def __init__(self, u, t, c): self._u = u; self._s = ClosedState()
    def stateName(self): return self._s.name()
    def execute(self, p, n):
        if self._s.name() == "OPEN": return "CIRCUIT_OPEN"
        elif self._s.name() == "HALF_OPEN": return self._u.call(p)
        return self._u.call(p)
`,
        `from abc import ABC, abstractmethod
class UpstreamService(ABC):
    @abstractmethod
    def call(self, p): raise NotImplementedError
class BreakerState(ABC):
    @abstractmethod
    def name(self): raise NotImplementedError
    @abstractmethod
    def execute(self, b, p, n): raise NotImplementedError
class HalfOpenState(BreakerState):
    def name(self): return "HALF_OPEN"
    def execute(self, b, p, n):
        ok, r = b.invokeUpstream(p)
        if ok: b.resetFailures(); b.setState(ClosedState()); return r
        b.setState(OpenState()); return "UPSTREAM_ERROR"
class OpenState(BreakerState):
    def name(self): return "OPEN"
    def execute(self, b, p, n):
        if n - b.openedAt() < b.cooldownMs(): return "CIRCUIT_OPEN"
        h = HalfOpenState(); b.setState(h); return h.execute(b, p, n)
class ClosedState(BreakerState):
    def name(self): return "CLOSED"
    def execute(self, b, p, n):
        ok, r = b.invokeUpstream(p)
        if ok: b.resetFailures(); return r
        if b.incFailures() >= b.threshold(): b.markOpened(n); b.setState(OpenState())
        return "UPSTREAM_ERROR"
class CircuitBreaker:
    def __init__(self, u, t, c): self._u = u; self._t = t; self._c = c; self._f = 0; self._o = 0; self._s = ClosedState()
    def setState(self, s): self._s = s
    def stateName(self): return self._s.name()
    def threshold(self): return self._t
    def cooldownMs(self): return self._c
    def resetFailures(self): self._f = 0
    def incFailures(self): self._f += 1; return self._f
    def openedAt(self): return self._o
    def markOpened(self, n): self._o = n
    def invokeUpstream(self, p):
        try:
            r = self._u.call(p)
            return (False, "UPSTREAM_ERROR") if isinstance(r, str) and r.startswith("ERR") else (True, r)
        except Exception: return False, "UPSTREAM_ERROR"
    def execute(self, p, n): return self._s.execute(self, p, n)
`,
      ],
      java: [
        `interface UpstreamService { String call(String p); }
interface BreakerState { String name(); String execute(CircuitBreaker b, String p, long n); }
class ClosedState implements BreakerState { public String name() { return "CLOSED"; } public String execute(CircuitBreaker b, String p, long n) { return p; } }
class OpenState implements BreakerState { public String name() { return "OPEN"; } public String execute(CircuitBreaker b, String p, long n) { return "CIRCUIT_OPEN"; } }
class HalfOpenState implements BreakerState { public String name() { return "HALF_OPEN"; } public String execute(CircuitBreaker b, String p, long n) { return p; } }
class CircuitBreaker {
    private final UpstreamService u;
    private final BreakerState s = new ClosedState();
    public CircuitBreaker(UpstreamService u, int t, long c) { this.u = u; }
    public String stateName() { return s.name(); }
    public String execute(String p, long n) {
        if ("OPEN".equals(s.name())) return "CIRCUIT_OPEN";
        else if ("HALF_OPEN".equals(s.name())) return u.call(p);
        return u.call(p);
    }
}
`,
        `interface UpstreamService { String call(String p); }
interface BreakerState { String name(); String execute(CircuitBreaker b, String p, long n); }
class HalfOpenState implements BreakerState {
    public String name() { return "HALF_OPEN"; }
    public String execute(CircuitBreaker b, String p, long n) {
        String r = b.invokeUpstream(p);
        if (!"UPSTREAM_ERROR".equals(r)) { b.resetFailures(); b.setState(new ClosedState()); return r; }
        b.setState(new OpenState());
        return "UPSTREAM_ERROR";
    }
}
class OpenState implements BreakerState {
    public String name() { return "OPEN"; }
    public String execute(CircuitBreaker b, String p, long n) {
        if (n - b.openedAt() < b.cooldownMs()) return "CIRCUIT_OPEN";
        BreakerState h = new HalfOpenState(); b.setState(h); return h.execute(b, p, n);
    }
}
class ClosedState implements BreakerState {
    public String name() { return "CLOSED"; }
    public String execute(CircuitBreaker b, String p, long n) {
        String r = b.invokeUpstream(p);
        if (!"UPSTREAM_ERROR".equals(r)) { b.resetFailures(); return r; }
        if (b.incFailures() >= b.threshold()) { b.markOpened(n); b.setState(new OpenState()); }
        return "UPSTREAM_ERROR";
    }
}
class CircuitBreaker {
    private final UpstreamService u; private final int t; private final long c; private int f = 0; private long o = 0; private BreakerState s = new ClosedState();
    public CircuitBreaker(UpstreamService u, int t, long c) { this.u = u; this.t = t; this.c = c; }
    public void setState(BreakerState s) { this.s = s; }
    public String stateName() { return s.name(); }
    public int threshold() { return t; }
    public long cooldownMs() { return c; }
    public void resetFailures() { f = 0; }
    public int incFailures() { return ++f; }
    public long openedAt() { return o; }
    public void markOpened(long n) { o = n; }
    public String invokeUpstream(String p) { try { String r = u.call(p); return (r != null && r.startsWith("ERR")) ? "UPSTREAM_ERROR" : r; } catch (RuntimeException e) { return "UPSTREAM_ERROR"; } }
    public String execute(String p, long n) { return s.execute(this, p, n); }
}
`,
      ],
      javascript: [
        `'use strict';
class UpstreamService { call() {} }
class BreakerState { name() {} execute() {} }
class ClosedState extends BreakerState { name() { return 'CLOSED'; } }
class OpenState extends BreakerState { name() { return 'OPEN'; } }
class HalfOpenState extends BreakerState { name() { return 'HALF_OPEN'; } }
class CircuitBreaker {
    constructor(u) { this._u = u; this._s = new ClosedState(); }
    stateName() { return this._s.name(); }
    execute(p) {
        if (this._s.name() === 'OPEN') return 'CIRCUIT_OPEN';
        else if (this._s.name() === 'HALF_OPEN') return this._u.call(p);
        return this._u.call(p);
    }
}
module.exports = { UpstreamService, BreakerState, ClosedState, OpenState, HalfOpenState, CircuitBreaker };
`,
        `'use strict';
class UpstreamService { call() { throw new Error('Abstract'); } }
class BreakerState { name() { throw new Error('Abstract'); } execute() {} }
class HalfOpenState extends BreakerState {
    name() { return 'HALF_OPEN'; }
    execute(b, p) {
        const [ok, r] = b.invokeUpstream(p);
        if (ok) { b.resetFailures(); b.setState(new ClosedState()); return r; }
        b.setState(new OpenState()); return 'UPSTREAM_ERROR';
    }
}
class OpenState extends BreakerState {
    name() { return 'OPEN'; }
    execute(b, p, n) {
        if (n - b.openedAt() < b.cooldownMs()) return 'CIRCUIT_OPEN';
        const h = new HalfOpenState(); b.setState(h); return h.execute(b, p, n);
    }
}
class ClosedState extends BreakerState {
    name() { return 'CLOSED'; }
    execute(b, p, n) {
        const [ok, r] = b.invokeUpstream(p);
        if (ok) { b.resetFailures(); return r; }
        if (b.incFailures() >= b.threshold()) { b.markOpened(n); b.setState(new OpenState()); }
        return 'UPSTREAM_ERROR';
    }
}
class CircuitBreaker {
    constructor(u, t, c) { this._u = u; this._t = t; this._c = c; this._f = 0; this._o = 0; this._s = new ClosedState(); }
    setState(s) { this._s = s; }
    stateName() { return this._s.name(); }
    threshold() { return this._t; }
    cooldownMs() { return this._c; }
    resetFailures() { this._f = 0; }
    incFailures() { return ++this._f; }
    openedAt() { return this._o; }
    markOpened(n) { this._o = n; }
    invokeUpstream(p) { try { const r = this._u.call(p); return typeof r === 'string' && r.startsWith('ERR') ? [false, 'UPSTREAM_ERROR'] : [true, r]; } catch { return [false, 'UPSTREAM_ERROR']; } }
    execute(p, n) { return this._s.execute(this, p, n); }
}
module.exports = { UpstreamService, BreakerState, ClosedState, OpenState, HalfOpenState, CircuitBreaker };
`,
      ],
    },
    editorial: {
      vi: 'Áp dụng State cho Circuit Breaker tách biệt rõ logic của `ClosedState`, `OpenState` (short-circuit theo cooldown) và `HalfOpenState` (re-trip ngay khi probe lỗi).',
      en: 'Modeling `CircuitBreaker` via `BreakerState` isolates `ClosedState`, `OpenState` short-circuiting, and `HalfOpenState` probe recovery.',
    },
  },
];
