export const creationalPacks = [
  {
    slug: '01-factory-method-logistics',
    title: 'Factory Method: Điều phối vận tải đa phương thức',
    difficulty: 'easy',
    tags: ['design-pattern', 'creational', 'factory-method', 'ocp'],
    statement: {
      vi: 'Hệ thống điều phối vận tải hiện tại đang gom toàn bộ logic khởi tạo `TruckTransport`, `ShipTransport`, `AirTransport` vào một chuỗi `switch`/`if-else` trong `LogisticsCreator::planDelivery`. Hãy tái cấu trúc theo **Factory Method**: tách interface `Transport`, lớp trừu tượng `LogisticsCreator` với `createTransport()`, và các creator cụ thể `RoadLogistics`, `SeaLogistics`, `AirLogistics`.\n\n**Yêu cầu:**\n- `Transport` có phương thức `deliver(weightKg)` trả về chuỗi `"<MODE>:<cost>"` (`ROAD` 5$/kg, `SEA` 2$/kg + 20$, `AIR` 12$/kg + 50$).\n- `LogisticsCreator` không phụ thuộc trực tiếp vào lớp vận tải cụ thể và mỗi lần gọi `createTransport()` phải tạo instance mới.',
      en: 'The current freight dispatcher hardcodes `TruckTransport`, `ShipTransport`, and `AirTransport` inside a `switch`/`if-else` block in `LogisticsCreator`. Refactor it to **Factory Method** with a `Transport` abstraction, abstract `LogisticsCreator.createTransport()`, and concrete creators `RoadLogistics`, `SeaLogistics`, and `AirLogistics`.\n\n**Contract:**\n- `Transport.deliver(weightKg)` returns `"<MODE>:<cost>"` (`ROAD`: `5*w`, `SEA`: `2*w+20`, `AIR`: `12*w+50`).\n- `LogisticsCreator` delegates via `createTransport()` without direct concrete instantiation.',
    },
    samples: [
      { input: { mode: 'road', weightKg: 10 }, expected: 'ROAD:50', explanation: 'Road transport charges 5 * 10 = 50' },
    ],
    testcases: [
      { id: 'case-01', input: { mode: 'road', weightKg: 10 }, expected: 'ROAD:50', hidden: false },
      { id: 'case-02', input: { mode: 'sea', weightKg: 15 }, expected: 'SEA:50', hidden: true },
      { id: 'case-03', input: { mode: 'air', weightKg: 5 }, expected: 'AIR:110', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'factory-method-logistics',
      patternName: 'Factory Method',
      patternFamily: 'creational',
      antiPattern: {
        name: 'Monolithic Creator Switch',
        smell: 'LogisticsCreator branches on string mode and instantiates concrete transports directly',
        symptoms: ['Violates Open/Closed Principle on new transport modes', 'Tight coupling to every concrete Transport'],
      },
      umlGraph: {
        nodes: [
          { id: 'Transport', label: 'Transport', stereotype: 'interface' },
          { id: 'TruckTransport', label: 'TruckTransport' },
          { id: 'ShipTransport', label: 'ShipTransport' },
          { id: 'AirTransport', label: 'AirTransport' },
          { id: 'LogisticsCreator', label: 'LogisticsCreator', stereotype: 'abstract' },
          { id: 'RoadLogistics', label: 'RoadLogistics' },
          { id: 'SeaLogistics', label: 'SeaLogistics' },
          { id: 'AirLogistics', label: 'AirLogistics' },
        ],
        edges: [
          { from: 'TruckTransport', to: 'Transport', kind: 'implements' },
          { from: 'ShipTransport', to: 'Transport', kind: 'implements' },
          { from: 'AirTransport', to: 'Transport', kind: 'implements' },
          { from: 'RoadLogistics', to: 'LogisticsCreator', kind: 'extends' },
          { from: 'SeaLogistics', to: 'LogisticsCreator', kind: 'extends' },
          { from: 'AirLogistics', to: 'LogisticsCreator', kind: 'extends' },
          { from: 'LogisticsCreator', to: 'Transport', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'LogisticsCreator', message: 'planDelivery(weightKg)' },
        { step: 2, from: 'LogisticsCreator', to: 'ConcreteCreator', message: 'createTransport()' },
        { step: 3, from: 'LogisticsCreator', to: 'Transport', message: 'deliver(weightKg)' },
      ],
      tradeoffs: {
        pros: ['Adding a new transport mode requires zero edits to LogisticsCreator', 'Isolates product creation in subclasses'],
        cons: ['Introduces one creator subclass per product variant'],
        whenToUse: 'When a framework or coordinator cannot anticipate the exact concrete product class it must create.',
      },
      structuralRules: [
        {
          id: 'declare-factory-method-types',
          kind: 'require_declarations',
          abstractOrInterface: ['Transport', 'LogisticsCreator'],
          classes: ['Transport', 'LogisticsCreator', 'RoadLogistics', 'SeaLogistics', 'AirLogistics'],
          methods: [
            { name: 'deliver', owner: 'Transport' },
            { name: 'createTransport', owner: 'LogisticsCreator' },
            { name: 'planDelivery', owner: 'LogisticsCreator' },
          ],
          minInterfaces: 2,
        },
        {
          id: 'no-type-switch-in-creator',
          kind: 'forbid_type_dispatch',
          targets: ['LogisticsCreator'],
        },
        {
          id: 'no-concrete-transport-in-creator',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['LogisticsCreator'],
          forbiddenConcretes: ['TruckTransport', 'ShipTransport', 'AirTransport'],
        },
        {
          id: 'creator-delegates-to-transport',
          kind: 'require_delegation',
          fromClasses: ['LogisticsCreator'],
          collaboratorTypes: ['Transport'],
          delegatedMethods: ['deliver'],
          requireFieldOrMember: false,
          minSubclasses: [{ base: 'LogisticsCreator', count: 3 }],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Road, Sea, and Air creators compute exact delivery quotes.',
          totalCount: 3,
          driver: {
            cpp: {
              body: `
RoadLogistics road;
SeaLogistics sea;
AirLogistics air;
assertEq(road.planDelivery(10), std::string("ROAD:50"));
assertEq(sea.planDelivery(15), std::string("SEA:50"));
assertEq(air.planDelivery(5), std::string("AIR:110"));
`,
            },
            python: `
assertEq(sub.RoadLogistics().planDelivery(10), "ROAD:50")
assertEq(sub.SeaLogistics().planDelivery(15), "SEA:50")
assertEq(sub.AirLogistics().planDelivery(5), "AIR:110")
`,
            java: {
              body: `
assertEq.accept(new RoadLogistics().planDelivery(10), "ROAD:50");
assertEq.accept(new SeaLogistics().planDelivery(15), "SEA:50");
assertEq.accept(new AirLogistics().planDelivery(5), "AIR:110");
`,
            },
            javascript: `
assertEq(new sub.RoadLogistics().planDelivery(10), 'ROAD:50');
assertEq(new sub.SeaLogistics().planDelivery(15), 'SEA:50');
assertEq(new sub.AirLogistics().planDelivery(5), 'AIR:110');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Factory Lifecycle Invariant',
          description: 'Repeated createTransport() calls produce independent Transport instances.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
RoadLogistics road;
auto t1 = road.createTransport();
auto t2 = road.createTransport();
check(t1 != nullptr && t2 != nullptr && t1.get() != t2.get());
assertEq(t1->deliver(4), std::string("ROAD:20"));
`,
            },
            python: `
road = sub.RoadLogistics()
t1 = road.createTransport()
t2 = road.createTransport()
check(t1 is not None and t2 is not None and t1 is not t2)
assertEq(t1.deliver(4), "ROAD:20")
`,
            java: {
              body: `
RoadLogistics road = new RoadLogistics();
Transport t1 = road.createTransport();
Transport t2 = road.createTransport();
check.accept(t1 != null && t2 != null && t1 != t2);
assertEq.accept(t1.deliver(4), "ROAD:20");
`,
            },
            javascript: `
const road = new sub.RoadLogistics();
const t1 = road.createTransport();
const t2 = road.createTransport();
check(t1 !== null && t2 !== null && t1 !== t2);
assertEq(t1.deliver(4), 'ROAD:20');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Extensibility Probe',
          description: 'Plugs in a brand-new DroneLogistics creator without modifying candidate code.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class DroneTransport : public Transport {
public:
    std::string deliver(int weightKg) override {
        return "DRONE:" + std::to_string(weightKg * 20);
    }
};
class DroneLogistics : public LogisticsCreator {
public:
    std::shared_ptr<Transport> createTransport() override {
        return std::make_shared<DroneTransport>();
    }
};
`,
              body: `
DroneLogistics drone;
LogisticsCreator& baseRef = drone;
assertEq(baseRef.planDelivery(3), std::string("DRONE:60"));
assertEq(baseRef.planDelivery(0), std::string("DRONE:0"));
`,
            },
            python: `
class DroneTransport(sub.Transport):
    def deliver(self, weightKg):
        return f"DRONE:{weightKg * 20}"

class DroneLogistics(sub.LogisticsCreator):
    def createTransport(self):
        return DroneTransport()

creator = DroneLogistics()
assertEq(creator.planDelivery(3), "DRONE:60")
assertEq(creator.planDelivery(0), "DRONE:0")
`,
            java: {
              decl: `
    static class DroneTransport implements Transport {
        public String deliver(int weightKg) { return "DRONE:" + (weightKg * 20); }
    }
    static class DroneLogistics extends LogisticsCreator {
        public Transport createTransport() { return new DroneTransport(); }
    }
`,
              body: `
LogisticsCreator drone = new DroneLogistics();
assertEq.accept(drone.planDelivery(3), "DRONE:60");
assertEq.accept(drone.planDelivery(0), "DRONE:0");
`,
            },
            javascript: `
class DroneTransport extends sub.Transport {
    deliver(weightKg) { return \`DRONE:\${weightKg * 20}\`; }
}
class DroneLogistics extends sub.LogisticsCreator {
    createTransport() { return new DroneTransport(); }
}
const drone = new DroneLogistics();
assertEq(drone.planDelivery(3), 'DRONE:60');
assertEq(drone.planDelivery(0), 'DRONE:0');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class TruckTransport { public: std::string deliver(int w) { return "ROAD:" + std::to_string(w * 5); } };
class ShipTransport { public: std::string deliver(int w) { return "SEA:" + std::to_string(w * 2 + 20); } };
class AirTransport { public: std::string deliver(int w) { return "AIR:" + std::to_string(w * 12 + 50); } };

class LogisticsCreator {
public:
    std::string planDelivery(const std::string& mode, int w) {
        if (mode == "road") { TruckTransport t; return t.deliver(w); }
        else if (mode == "sea") { ShipTransport s; return s.deliver(w); }
        else { AirTransport a; return a.deliver(w); }
    }
};
`,
      python: `class TruckTransport:
    def deliver(self, w): return f"ROAD:{w * 5}"

class ShipTransport:
    def deliver(self, w): return f"SEA:{w * 2 + 20}"

class AirTransport:
    def deliver(self, w): return f"AIR:{w * 12 + 50}"

class LogisticsCreator:
    def planDelivery(self, mode, w):
        if mode == "road":
            return TruckTransport().deliver(w)
        elif mode == "sea":
            return ShipTransport().deliver(w)
        return AirTransport().deliver(w)
`,
      java: `// Keep top-level classes package-private in this single file
class TruckTransport { String deliver(int w) { return "ROAD:" + (w * 5); } }
class ShipTransport { String deliver(int w) { return "SEA:" + (w * 2 + 20); } }
class AirTransport { String deliver(int w) { return "AIR:" + (w * 12 + 50); } }

class LogisticsCreator {
    String planDelivery(String mode, int w) {
        if ("road".equals(mode)) return new TruckTransport().deliver(w);
        else if ("sea".equals(mode)) return new ShipTransport().deliver(w);
        else return new AirTransport().deliver(w);
    }
}
`,
      javascript: `'use strict';
class TruckTransport { deliver(w) { return \`ROAD:\${w * 5}\`; } }
class ShipTransport { deliver(w) { return \`SEA:\${w * 2 + 20}\`; } }
class AirTransport { deliver(w) { return \`AIR:\${w * 12 + 50}\`; } }

class LogisticsCreator {
    planDelivery(mode, w) {
        if (mode === 'road') return new TruckTransport().deliver(w);
        else if (mode === 'sea') return new ShipTransport().deliver(w);
        return new AirTransport().deliver(w);
    }
}
module.exports = { TruckTransport, ShipTransport, AirTransport, LogisticsCreator };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

class Transport {
public:
    virtual ~Transport() = default;
    virtual std::string deliver(int weightKg) = 0;
};

class TruckTransport : public Transport {
public:
    std::string deliver(int weightKg) override { return "ROAD:" + std::to_string(weightKg * 5); }
};

class ShipTransport : public Transport {
public:
    std::string deliver(int weightKg) override { return "SEA:" + std::to_string(weightKg * 2 + 20); }
};

class AirTransport : public Transport {
public:
    std::string deliver(int weightKg) override { return "AIR:" + std::to_string(weightKg * 12 + 50); }
};

class LogisticsCreator {
public:
    virtual ~LogisticsCreator() = default;
    virtual std::shared_ptr<Transport> createTransport() = 0;
    virtual std::string planDelivery(int weightKg) {
        auto transport = createTransport();
        return transport->deliver(weightKg);
    }
};

class RoadLogistics : public LogisticsCreator {
public:
    std::shared_ptr<Transport> createTransport() override { return std::make_shared<TruckTransport>(); }
};

class SeaLogistics : public LogisticsCreator {
public:
    std::shared_ptr<Transport> createTransport() override { return std::make_shared<ShipTransport>(); }
};

class AirLogistics : public LogisticsCreator {
public:
    std::shared_ptr<Transport> createTransport() override { return std::make_shared<AirTransport>(); }
};
`,
      python: `from abc import ABC, abstractmethod

class Transport(ABC):
    @abstractmethod
    def deliver(self, weightKg):
        raise NotImplementedError

class TruckTransport(Transport):
    def deliver(self, weightKg):
        return f"ROAD:{weightKg * 5}"

class ShipTransport(Transport):
    def deliver(self, weightKg):
        return f"SEA:{weightKg * 2 + 20}"

class AirTransport(Transport):
    def deliver(self, weightKg):
        return f"AIR:{weightKg * 12 + 50}"

class LogisticsCreator(ABC):
    @abstractmethod
    def createTransport(self):
        raise NotImplementedError

    def planDelivery(self, weightKg):
        transport = self.createTransport()
        return transport.deliver(weightKg)

class RoadLogistics(LogisticsCreator):
    def createTransport(self):
        return TruckTransport()

class SeaLogistics(LogisticsCreator):
    def createTransport(self):
        return ShipTransport()

class AirLogistics(LogisticsCreator):
    def createTransport(self):
        return AirTransport()
`,
      java: `interface Transport {
    String deliver(int weightKg);
}

class TruckTransport implements Transport {
    public String deliver(int weightKg) { return "ROAD:" + (weightKg * 5); }
}

class ShipTransport implements Transport {
    public String deliver(int weightKg) { return "SEA:" + (weightKg * 2 + 20); }
}

class AirTransport implements Transport {
    public String deliver(int weightKg) { return "AIR:" + (weightKg * 12 + 50); }
}

abstract class LogisticsCreator {
    public abstract Transport createTransport();
    public String planDelivery(int weightKg) {
        Transport transport = createTransport();
        return transport.deliver(weightKg);
    }
}

class RoadLogistics extends LogisticsCreator {
    public Transport createTransport() { return new TruckTransport(); }
}

class SeaLogistics extends LogisticsCreator {
    public Transport createTransport() { return new ShipTransport(); }
}

class AirLogistics extends LogisticsCreator {
    public Transport createTransport() { return new AirTransport(); }
}
`,
      javascript: `'use strict';
class Transport {
    deliver() { throw new Error('Abstract method'); }
}
class TruckTransport extends Transport {
    deliver(weightKg) { return \`ROAD:\${weightKg * 5}\`; }
}
class ShipTransport extends Transport {
    deliver(weightKg) { return \`SEA:\${weightKg * 2 + 20}\`; }
}
class AirTransport extends Transport {
    deliver(weightKg) { return \`AIR:\${weightKg * 12 + 50}\`; }
}
class LogisticsCreator {
    createTransport() { throw new Error('Abstract method'); }
    planDelivery(weightKg) {
        const transport = this.createTransport();
        return transport.deliver(weightKg);
    }
}
class RoadLogistics extends LogisticsCreator {
    createTransport() { return new TruckTransport(); }
}
class SeaLogistics extends LogisticsCreator {
    createTransport() { return new ShipTransport(); }
}
class AirLogistics extends LogisticsCreator {
    createTransport() { return new AirTransport(); }
}
module.exports = {
    Transport, TruckTransport, ShipTransport, AirTransport,
    LogisticsCreator, RoadLogistics, SeaLogistics, AirLogistics,
};
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: if/else cheating + concrete coupling in LogisticsCreator
        `#include <memory>
#include <string>
class Transport { public: virtual ~Transport() = default; virtual std::string deliver(int w) = 0; };
class TruckTransport : public Transport { public: std::string deliver(int w) override { return "ROAD:" + std::to_string(w * 5); } };
class ShipTransport : public Transport { public: std::string deliver(int w) override { return "SEA:" + std::to_string(w * 2 + 20); } };
class AirTransport : public Transport { public: std::string deliver(int w) override { return "AIR:" + std::to_string(w * 12 + 50); } };
class LogisticsCreator {
    std::string mode = "road";
public:
    virtual ~LogisticsCreator() = default;
    virtual std::shared_ptr<Transport> createTransport() {
        if (mode == "road") return std::make_shared<TruckTransport>();
        else if (mode == "sea") return std::make_shared<ShipTransport>();
        return std::make_shared<AirTransport>();
    }
    virtual std::string planDelivery(int w) { return createTransport()->deliver(w); }
};
class RoadLogistics : public LogisticsCreator { public: std::shared_ptr<Transport> createTransport() override { return std::make_shared<TruckTransport>(); } };
class SeaLogistics : public LogisticsCreator { public: std::shared_ptr<Transport> createTransport() override { return std::make_shared<ShipTransport>(); } };
class AirLogistics : public LogisticsCreator { public: std::shared_ptr<Transport> createTransport() override { return std::make_shared<AirTransport>(); } };
`,
        // Mutant 2: caches singleton transport (fails Phase B freshness) and wrong formula
        `#include <memory>
#include <string>
class Transport { public: virtual ~Transport() = default; virtual std::string deliver(int w) = 0; };
class TruckTransport : public Transport { public: std::string deliver(int w) override { return "ROAD:" + std::to_string(w * 6); } };
class ShipTransport : public Transport { public: std::string deliver(int w) override { return "SEA:" + std::to_string(w * 2 + 20); } };
class AirTransport : public Transport { public: std::string deliver(int w) override { return "AIR:" + std::to_string(w * 12 + 50); } };
class LogisticsCreator {
public:
    virtual ~LogisticsCreator() = default;
    virtual std::shared_ptr<Transport> createTransport() = 0;
    virtual std::string planDelivery(int w) { auto t = createTransport(); return t->deliver(w); }
};
class RoadLogistics : public LogisticsCreator {
    std::shared_ptr<Transport> cached = std::make_shared<TruckTransport>();
public:
    std::shared_ptr<Transport> createTransport() override { return cached; }
};
class SeaLogistics : public LogisticsCreator { public: std::shared_ptr<Transport> createTransport() override { return std::make_shared<ShipTransport>(); } };
class AirLogistics : public LogisticsCreator { public: std::shared_ptr<Transport> createTransport() override { return std::make_shared<AirTransport>(); } };
`,
      ],
      python: [
        `from abc import ABC
class Transport(ABC):
    def deliver(self, w): raise NotImplementedError
class TruckTransport(Transport):
    def deliver(self, w): return f"ROAD:{w * 5}"
class ShipTransport(Transport):
    def deliver(self, w): return f"SEA:{w * 2 + 20}"
class AirTransport(Transport):
    def deliver(self, w): return f"AIR:{w * 12 + 50}"
class LogisticsCreator(ABC):
    def createTransport(self, mode="road"):
        if mode == "road": return TruckTransport()
        elif mode == "sea": return ShipTransport()
        return AirTransport()
    def planDelivery(self, w): return self.createTransport().deliver(w)
class RoadLogistics(LogisticsCreator):
    def createTransport(self): return TruckTransport()
class SeaLogistics(LogisticsCreator):
    def createTransport(self): return ShipTransport()
class AirLogistics(LogisticsCreator):
    def createTransport(self): return AirTransport()
`,
        `from abc import ABC, abstractmethod
class Transport(ABC):
    @abstractmethod
    def deliver(self, w): raise NotImplementedError
class TruckTransport(Transport):
    def deliver(self, w): return f"ROAD:{w * 4}"
class ShipTransport(Transport):
    def deliver(self, w): return f"SEA:{w * 2 + 20}"
class AirTransport(Transport):
    def deliver(self, w): return f"AIR:{w * 12 + 50}"
class LogisticsCreator(ABC):
    @abstractmethod
    def createTransport(self): raise NotImplementedError
    def planDelivery(self, w): return self.createTransport().deliver(w)
class RoadLogistics(LogisticsCreator):
    _shared = TruckTransport()
    def createTransport(self): return self._shared
class SeaLogistics(LogisticsCreator):
    def createTransport(self): return ShipTransport()
class AirLogistics(LogisticsCreator):
    def createTransport(self): return AirTransport()
`,
      ],
      java: [
        `interface Transport { String deliver(int w); }
class TruckTransport implements Transport { public String deliver(int w) { return "ROAD:" + (w * 5); } }
class ShipTransport implements Transport { public String deliver(int w) { return "SEA:" + (w * 2 + 20); } }
class AirTransport implements Transport { public String deliver(int w) { return "AIR:" + (w * 12 + 50); } }
abstract class LogisticsCreator {
    String mode = "road";
    public Transport createTransport() {
        if ("road".equals(mode)) return new TruckTransport();
        else if ("sea".equals(mode)) return new ShipTransport();
        return new AirTransport();
    }
    public String planDelivery(int w) { return createTransport().deliver(w); }
}
class RoadLogistics extends LogisticsCreator { public Transport createTransport() { return new TruckTransport(); } }
class SeaLogistics extends LogisticsCreator { public Transport createTransport() { return new ShipTransport(); } }
class AirLogistics extends LogisticsCreator { public Transport createTransport() { return new AirTransport(); } }
`,
        `interface Transport { String deliver(int w); }
class TruckTransport implements Transport { public String deliver(int w) { return "ROAD:" + (w * 9); } }
class ShipTransport implements Transport { public String deliver(int w) { return "SEA:" + (w * 2 + 20); } }
class AirTransport implements Transport { public String deliver(int w) { return "AIR:" + (w * 12 + 50); } }
abstract class LogisticsCreator {
    public abstract Transport createTransport();
    public String planDelivery(int w) { Transport t = createTransport(); return t.deliver(w); }
}
class RoadLogistics extends LogisticsCreator {
    private final Transport shared = new TruckTransport();
    public Transport createTransport() { return shared; }
}
class SeaLogistics extends LogisticsCreator { public Transport createTransport() { return new ShipTransport(); } }
class AirLogistics extends LogisticsCreator { public Transport createTransport() { return new AirTransport(); } }
`,
      ],
      javascript: [
        `'use strict';
class Transport { deliver() { throw new Error('Abstract'); } }
class TruckTransport extends Transport { deliver(w) { return \`ROAD:\${w * 5}\`; } }
class ShipTransport extends Transport { deliver(w) { return \`SEA:\${w * 2 + 20}\`; } }
class AirTransport extends Transport { deliver(w) { return \`AIR:\${w * 12 + 50}\`; } }
class LogisticsCreator {
    createTransport(mode = 'road') {
        if (mode === 'road') return new TruckTransport();
        else if (mode === 'sea') return new ShipTransport();
        return new AirTransport();
    }
    planDelivery(w) { return this.createTransport().deliver(w); }
}
class RoadLogistics extends LogisticsCreator { createTransport() { return new TruckTransport(); } }
class SeaLogistics extends LogisticsCreator { createTransport() { return new ShipTransport(); } }
class AirLogistics extends LogisticsCreator { createTransport() { return new AirTransport(); } }
module.exports = { Transport, TruckTransport, ShipTransport, AirTransport, LogisticsCreator, RoadLogistics, SeaLogistics, AirLogistics };
`,
        `'use strict';
class Transport { deliver() { throw new Error('Abstract'); } }
class TruckTransport extends Transport { deliver(w) { return \`ROAD:\${w * 9}\`; } }
class ShipTransport extends Transport { deliver(w) { return \`SEA:\${w * 2 + 20}\`; } }
class AirTransport extends Transport { deliver(w) { return \`AIR:\${w * 12 + 50}\`; } }
class LogisticsCreator {
    createTransport() { throw new Error('Abstract'); }
    planDelivery(w) { const t = this.createTransport(); return t.deliver(w); }
}
const sharedTruck = new TruckTransport();
class RoadLogistics extends LogisticsCreator { createTransport() { return sharedTruck; } }
class SeaLogistics extends LogisticsCreator { createTransport() { return new ShipTransport(); } }
class AirLogistics extends LogisticsCreator { createTransport() { return new AirTransport(); } }
module.exports = { Transport, TruckTransport, ShipTransport, AirTransport, LogisticsCreator, RoadLogistics, SeaLogistics, AirLogistics };
`,
      ],
    },
    editorial: {
      vi: 'Tách `Transport` thành interface/abstract base và đẩy việc khởi tạo sang `createTransport()` của từng lớp con `RoadLogistics`, `SeaLogistics`, `AirLogistics` giúp `LogisticsCreator` tuân thủ Open/Closed Principle.',
      en: 'Extracting `Transport` and deferring instantiation to `createTransport()` in subclasses decouples `LogisticsCreator` from concrete transports and satisfies the Open/Closed Principle.',
    },
  },

  {
    slug: '02-abstract-factory-cloud-kit',
    title: 'Abstract Factory: Bộ hạ tầng đa đám mây',
    difficulty: 'medium',
    tags: ['design-pattern', 'creational', 'abstract-factory', 'ocp'],
    statement: {
      vi: 'Hệ thống cấp phát hạ tầng cần tạo cặp tài nguyên đồng nhất cùng nhà cung cấp (`ComputeInstance` + `ObjectBucket`) cho AWS và GCP. Hiện tại `InfraProvisioner` dùng `if/else` theo chuỗi `provider` và có nguy cơ ghép nhầm tài nguyên khác vendor.\n\n**Yêu cầu:**\n- Abstract products: `ComputeInstance` (`vendor()`, `launch(size)` -> `"<VENDOR>-vm-<size>"`), `ObjectBucket` (`vendor()`, `attach(name)` -> `"<VENDOR>-bucket-<name>"`).\n- Abstract factory: `CloudFactory` (`createCompute()`, `createBucket()`), concrete `AwsCloudFactory`, `GcpCloudFactory`.\n- `InfraProvisioner` nhận `CloudFactory`, cài đặt `provision(size, bucketName)` trả về `"<vm>|<bucket>"`.',
      en: 'Refactor `InfraProvisioner` to **Abstract Factory** so `ComputeInstance` and `ObjectBucket` are created as matching vendor families (`AwsCloudFactory`, `GcpCloudFactory`) without `if/else` provider switches in `InfraProvisioner`.',
    },
    samples: [{ input: { vendor: 'aws', size: 'large', bucket: 'logs' }, expected: 'aws-vm-large|aws-bucket-logs' }],
    testcases: [
      { id: 'case-01', input: { vendor: 'aws', size: 'large', bucket: 'logs' }, expected: 'aws-vm-large|aws-bucket-logs', hidden: false },
      { id: 'case-02', input: { vendor: 'gcp', size: 'small', bucket: 'media' }, expected: 'gcp-vm-small|gcp-bucket-media', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'abstract-factory-cloud-kit',
      patternName: 'Abstract Factory',
      patternFamily: 'creational',
      antiPattern: { name: 'Vendor Switch & Cross-Family Mix', smell: 'InfraProvisioner branches on provider string and instantiates concrete cloud resources directly' },
      umlGraph: {
        nodes: [
          { id: 'CloudFactory', label: 'CloudFactory', stereotype: 'interface' },
          { id: 'ComputeInstance', label: 'ComputeInstance', stereotype: 'interface' },
          { id: 'ObjectBucket', label: 'ObjectBucket', stereotype: 'interface' },
          { id: 'AwsCloudFactory', label: 'AwsCloudFactory' },
          { id: 'GcpCloudFactory', label: 'GcpCloudFactory' },
          { id: 'InfraProvisioner', label: 'InfraProvisioner' },
        ],
        edges: [
          { from: 'AwsCloudFactory', to: 'CloudFactory', kind: 'implements' },
          { from: 'GcpCloudFactory', to: 'CloudFactory', kind: 'implements' },
          { from: 'InfraProvisioner', to: 'CloudFactory', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'InfraProvisioner', message: 'provision(size, bucket)' },
        { step: 2, from: 'InfraProvisioner', to: 'CloudFactory', message: 'createCompute() & createBucket()' },
      ],
      tradeoffs: {
        pros: ['Guarantees product-family compatibility across vendors', 'Isolates concrete cloud SDKs from orchestrator'],
        cons: ['Adding a new product type requires updating CloudFactory interface'],
        whenToUse: 'When a client needs families of related products without depending on their concrete classes.',
      },
      structuralRules: [
        {
          id: 'declare-abstract-factory-types',
          kind: 'require_declarations',
          abstractOrInterface: ['CloudFactory', 'ComputeInstance', 'ObjectBucket'],
          classes: ['CloudFactory', 'ComputeInstance', 'ObjectBucket', 'AwsCloudFactory', 'GcpCloudFactory', 'InfraProvisioner'],
          methods: [
            { name: 'createCompute', owner: 'CloudFactory' },
            { name: 'createBucket', owner: 'CloudFactory' },
            { name: 'provision', owner: 'InfraProvisioner' },
          ],
          minInterfaces: 3,
        },
        { id: 'no-vendor-switch', kind: 'forbid_type_dispatch', targets: ['InfraProvisioner'] },
        {
          id: 'no-concrete-cloud-in-provisioner',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['InfraProvisioner'],
          forbiddenConcretes: ['AwsCompute', 'AwsBucket', 'GcpCompute', 'GcpBucket', 'AwsCloudFactory', 'GcpCloudFactory'],
        },
        {
          id: 'provisioner-delegates-factory',
          kind: 'require_delegation',
          fromClasses: ['InfraProvisioner'],
          collaboratorTypes: ['CloudFactory'],
          delegatedMethods: ['createCompute', 'createBucket'],
          minSubclasses: [{ base: 'CloudFactory', count: 2 }],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'AWS and GCP factories provision matching VM and bucket descriptors.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
InfraProvisioner aws(std::make_shared<AwsCloudFactory>());
InfraProvisioner gcp(std::make_shared<GcpCloudFactory>());
assertEq(aws.provision("large", "logs"), std::string("aws-vm-large|aws-bucket-logs"));
assertEq(gcp.provision("small", "media"), std::string("gcp-vm-small|gcp-bucket-media"));
`,
            },
            python: `
aws = sub.InfraProvisioner(sub.AwsCloudFactory())
gcp = sub.InfraProvisioner(sub.GcpCloudFactory())
assertEq(aws.provision("large", "logs"), "aws-vm-large|aws-bucket-logs")
assertEq(gcp.provision("small", "media"), "gcp-vm-small|gcp-bucket-media")
`,
            java: {
              body: `
InfraProvisioner aws = new InfraProvisioner(new AwsCloudFactory());
InfraProvisioner gcp = new InfraProvisioner(new GcpCloudFactory());
assertEq.accept(aws.provision("large", "logs"), "aws-vm-large|aws-bucket-logs");
assertEq.accept(gcp.provision("small", "media"), "gcp-vm-small|gcp-bucket-media");
`,
            },
            javascript: `
const aws = new sub.InfraProvisioner(new sub.AwsCloudFactory());
const gcp = new sub.InfraProvisioner(new sub.GcpCloudFactory());
assertEq(aws.provision('large', 'logs'), 'aws-vm-large|aws-bucket-logs');
assertEq(gcp.provision('small', 'media'), 'gcp-vm-small|gcp-bucket-media');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Family Consistency Invariant',
          description: 'Products returned by each factory belong to the same vendor family.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
AwsCloudFactory af;
GcpCloudFactory gf;
check(af.createCompute()->vendor() == "aws" && af.createBucket()->vendor() == "aws");
check(gf.createCompute()->vendor() == "gcp" && gf.createBucket()->vendor() == "gcp");
`,
            },
            python: `
af, gf = sub.AwsCloudFactory(), sub.GcpCloudFactory()
check(af.createCompute().vendor() == "aws" and af.createBucket().vendor() == "aws")
check(gf.createCompute().vendor() == "gcp" and gf.createBucket().vendor() == "gcp")
`,
            java: {
              body: `
CloudFactory af = new AwsCloudFactory(), gf = new GcpCloudFactory();
check.accept("aws".equals(af.createCompute().vendor()) && "aws".equals(af.createBucket().vendor()));
check.accept("gcp".equals(gf.createCompute().vendor()) && "gcp".equals(gf.createBucket().vendor()));
`,
            },
            javascript: `
const af = new sub.AwsCloudFactory(), gf = new sub.GcpCloudFactory();
check(af.createCompute().vendor() === 'aws' && af.createBucket().vendor() === 'aws');
check(gf.createCompute().vendor() === 'gcp' && gf.createBucket().vendor() === 'gcp');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Extensibility Probe',
          description: 'Injects AzureCloudFactory into InfraProvisioner without modifying candidate code.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class AzureCompute : public ComputeInstance {
public:
    std::string vendor() const override { return "azure"; }
    std::string launch(const std::string& size) override { return "azure-vm-" + size; }
};
class AzureBucket : public ObjectBucket {
public:
    std::string vendor() const override { return "azure"; }
    std::string attach(const std::string& name) override { return "azure-bucket-" + name; }
};
class AzureCloudFactory : public CloudFactory {
public:
    std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<AzureCompute>(); }
    std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<AzureBucket>(); }
};
`,
              body: `
InfraProvisioner azure(std::make_shared<AzureCloudFactory>());
assertEq(azure.provision("xl", "backup"), std::string("azure-vm-xl|azure-bucket-backup"));
check(AzureCloudFactory().createCompute()->vendor() == "azure");
`,
            },
            python: `
class AzureCompute(sub.ComputeInstance):
    def vendor(self): return "azure"
    def launch(self, size): return f"azure-vm-{size}"

class AzureBucket(sub.ObjectBucket):
    def vendor(self): return "azure"
    def attach(self, name): return f"azure-bucket-{name}"

class AzureCloudFactory(sub.CloudFactory):
    def createCompute(self): return AzureCompute()
    def createBucket(self): return AzureBucket()

azure = sub.InfraProvisioner(AzureCloudFactory())
assertEq(azure.provision("xl", "backup"), "azure-vm-xl|azure-bucket-backup")
check(AzureCloudFactory().createCompute().vendor() == "azure")
`,
            java: {
              decl: `
    static class AzureCompute implements ComputeInstance {
        public String vendor() { return "azure"; }
        public String launch(String size) { return "azure-vm-" + size; }
    }
    static class AzureBucket implements ObjectBucket {
        public String vendor() { return "azure"; }
        public String attach(String name) { return "azure-bucket-" + name; }
    }
    static class AzureCloudFactory implements CloudFactory {
        public ComputeInstance createCompute() { return new AzureCompute(); }
        public ObjectBucket createBucket() { return new AzureBucket(); }
    }
`,
              body: `
InfraProvisioner azure = new InfraProvisioner(new AzureCloudFactory());
assertEq.accept(azure.provision("xl", "backup"), "azure-vm-xl|azure-bucket-backup");
check.accept("azure".equals(new AzureCloudFactory().createCompute().vendor()));
`,
            },
            javascript: `
class AzureCompute extends sub.ComputeInstance {
    vendor() { return 'azure'; }
    launch(size) { return \`azure-vm-\${size}\`; }
}
class AzureBucket extends sub.ObjectBucket {
    vendor() { return 'azure'; }
    attach(name) { return \`azure-bucket-\${name}\`; }
}
class AzureCloudFactory extends sub.CloudFactory {
    createCompute() { return new AzureCompute(); }
    createBucket() { return new AzureBucket(); }
}
const azure = new sub.InfraProvisioner(new AzureCloudFactory());
assertEq(azure.provision('xl', 'backup'), 'azure-vm-xl|azure-bucket-backup');
check(new AzureCloudFactory().createCompute().vendor() === 'azure');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
class AwsCompute { public: std::string launch(const std::string& s) { return "aws-vm-" + s; } };
class AwsBucket { public: std::string attach(const std::string& n) { return "aws-bucket-" + n; } };
class GcpCompute { public: std::string launch(const std::string& s) { return "gcp-vm-" + s; } };
class GcpBucket { public: std::string attach(const std::string& n) { return "gcp-bucket-" + n; } };
class InfraProvisioner {
public:
    std::string provision(const std::string& vendor, const std::string& size, const std::string& bucket) {
        if (vendor == "aws") return AwsCompute().launch(size) + "|" + AwsBucket().attach(bucket);
        else return GcpCompute().launch(size) + "|" + GcpBucket().attach(bucket);
    }
};
`,
      python: `class AwsCompute:
    def launch(self, s): return f"aws-vm-{s}"
class AwsBucket:
    def attach(self, n): return f"aws-bucket-{n}"
class GcpCompute:
    def launch(self, s): return f"gcp-vm-{s}"
class GcpBucket:
    def attach(self, n): return f"gcp-bucket-{n}"
class InfraProvisioner:
    def provision(self, vendor, size, bucket):
        if vendor == "aws": return AwsCompute().launch(size) + "|" + AwsBucket().attach(bucket)
        elif vendor == "gcp": return GcpCompute().launch(size) + "|" + GcpBucket().attach(bucket)
        raise ValueError("unknown")
`,
      java: `class AwsCompute { String launch(String s) { return "aws-vm-" + s; } }
class AwsBucket { String attach(String n) { return "aws-bucket-" + n; } }
class GcpCompute { String launch(String s) { return "gcp-vm-" + s; } }
class GcpBucket { String attach(String n) { return "gcp-bucket-" + n; } }
class InfraProvisioner {
    String provision(String vendor, String size, String bucket) {
        if ("aws".equals(vendor)) return new AwsCompute().launch(size) + "|" + new AwsBucket().attach(bucket);
        else return new GcpCompute().launch(size) + "|" + new GcpBucket().attach(bucket);
    }
}
`,
      javascript: `'use strict';
class AwsCompute { launch(s) { return \`aws-vm-\${s}\`; } }
class AwsBucket { attach(n) { return \`aws-bucket-\${n}\`; } }
class GcpCompute { launch(s) { return \`gcp-vm-\${s}\`; } }
class GcpBucket { attach(n) { return \`gcp-bucket-\${n}\`; } }
class InfraProvisioner {
    provision(vendor, size, bucket) {
        if (vendor === 'aws') return new AwsCompute().launch(size) + '|' + new AwsBucket().attach(bucket);
        else if (vendor === 'gcp') return new GcpCompute().launch(size) + '|' + new GcpBucket().attach(bucket);
        throw new Error('unknown');
    }
}
module.exports = { AwsCompute, AwsBucket, GcpCompute, GcpBucket, InfraProvisioner };
`,
    },
    referenceSolutions: {
      cpp: `#include <memory>
#include <string>

class ComputeInstance {
public:
    virtual ~ComputeInstance() = default;
    virtual std::string vendor() const = 0;
    virtual std::string launch(const std::string& size) = 0;
};

class ObjectBucket {
public:
    virtual ~ObjectBucket() = default;
    virtual std::string vendor() const = 0;
    virtual std::string attach(const std::string& name) = 0;
};

class CloudFactory {
public:
    virtual ~CloudFactory() = default;
    virtual std::shared_ptr<ComputeInstance> createCompute() = 0;
    virtual std::shared_ptr<ObjectBucket> createBucket() = 0;
};

class AwsCompute : public ComputeInstance {
public:
    std::string vendor() const override { return "aws"; }
    std::string launch(const std::string& size) override { return "aws-vm-" + size; }
};
class AwsBucket : public ObjectBucket {
public:
    std::string vendor() const override { return "aws"; }
    std::string attach(const std::string& name) override { return "aws-bucket-" + name; }
};
class AwsCloudFactory : public CloudFactory {
public:
    std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<AwsCompute>(); }
    std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<AwsBucket>(); }
};

class GcpCompute : public ComputeInstance {
public:
    std::string vendor() const override { return "gcp"; }
    std::string launch(const std::string& size) override { return "gcp-vm-" + size; }
};
class GcpBucket : public ObjectBucket {
public:
    std::string vendor() const override { return "gcp"; }
    std::string attach(const std::string& name) override { return "gcp-bucket-" + name; }
};
class GcpCloudFactory : public CloudFactory {
public:
    std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<GcpCompute>(); }
    std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<GcpBucket>(); }
};

class InfraProvisioner {
    std::shared_ptr<CloudFactory> factory;
public:
    explicit InfraProvisioner(std::shared_ptr<CloudFactory> f) : factory(std::move(f)) {}
    std::string provision(const std::string& size, const std::string& bucketName) {
        auto compute = factory->createCompute();
        auto bucket = factory->createBucket();
        return compute->launch(size) + "|" + bucket->attach(bucketName);
    }
};
`,
      python: `from abc import ABC, abstractmethod

class ComputeInstance(ABC):
    @abstractmethod
    def vendor(self): raise NotImplementedError
    @abstractmethod
    def launch(self, size): raise NotImplementedError

class ObjectBucket(ABC):
    @abstractmethod
    def vendor(self): raise NotImplementedError
    @abstractmethod
    def attach(self, name): raise NotImplementedError

class CloudFactory(ABC):
    @abstractmethod
    def createCompute(self): raise NotImplementedError
    @abstractmethod
    def createBucket(self): raise NotImplementedError

class AwsCompute(ComputeInstance):
    def vendor(self): return "aws"
    def launch(self, size): return f"aws-vm-{size}"

class AwsBucket(ObjectBucket):
    def vendor(self): return "aws"
    def attach(self, name): return f"aws-bucket-{name}"

class AwsCloudFactory(CloudFactory):
    def createCompute(self): return AwsCompute()
    def createBucket(self): return AwsBucket()

class GcpCompute(ComputeInstance):
    def vendor(self): return "gcp"
    def launch(self, size): return f"gcp-vm-{size}"

class GcpBucket(ObjectBucket):
    def vendor(self): return "gcp"
    def attach(self, name): return f"gcp-bucket-{name}"

class GcpCloudFactory(CloudFactory):
    def createCompute(self): return GcpCompute()
    def createBucket(self): return GcpBucket()

class InfraProvisioner:
    def __init__(self, factory):
        self._factory = factory

    def provision(self, size, bucketName):
        compute = self._factory.createCompute()
        bucket = self._factory.createBucket()
        return f"{compute.launch(size)}|{bucket.attach(bucketName)}"
`,
      java: `interface ComputeInstance {
    String vendor();
    String launch(String size);
}
interface ObjectBucket {
    String vendor();
    String attach(String name);
}
interface CloudFactory {
    ComputeInstance createCompute();
    ObjectBucket createBucket();
}

class AwsCompute implements ComputeInstance {
    public String vendor() { return "aws"; }
    public String launch(String size) { return "aws-vm-" + size; }
}
class AwsBucket implements ObjectBucket {
    public String vendor() { return "aws"; }
    public String attach(String name) { return "aws-bucket-" + name; }
}
class AwsCloudFactory implements CloudFactory {
    public ComputeInstance createCompute() { return new AwsCompute(); }
    public ObjectBucket createBucket() { return new AwsBucket(); }
}

class GcpCompute implements ComputeInstance {
    public String vendor() { return "gcp"; }
    public String launch(String size) { return "gcp-vm-" + size; }
}
class GcpBucket implements ObjectBucket {
    public String vendor() { return "gcp"; }
    public String attach(String name) { return "gcp-bucket-" + name; }
}
class GcpCloudFactory implements CloudFactory {
    public ComputeInstance createCompute() { return new GcpCompute(); }
    public ObjectBucket createBucket() { return new GcpBucket(); }
}

class InfraProvisioner {
    private final CloudFactory factory;
    public InfraProvisioner(CloudFactory factory) { this.factory = factory; }
    public String provision(String size, String bucketName) {
        ComputeInstance compute = factory.createCompute();
        ObjectBucket bucket = factory.createBucket();
        return compute.launch(size) + "|" + bucket.attach(bucketName);
    }
}
`,
      javascript: `'use strict';
class ComputeInstance {
    vendor() { throw new Error('Abstract'); }
    launch() { throw new Error('Abstract'); }
}
class ObjectBucket {
    vendor() { throw new Error('Abstract'); }
    attach() { throw new Error('Abstract'); }
}
class CloudFactory {
    createCompute() { throw new Error('Abstract'); }
    createBucket() { throw new Error('Abstract'); }
}
class AwsCompute extends ComputeInstance {
    vendor() { return 'aws'; }
    launch(size) { return \`aws-vm-\${size}\`; }
}
class AwsBucket extends ObjectBucket {
    vendor() { return 'aws'; }
    attach(name) { return \`aws-bucket-\${name}\`; }
}
class AwsCloudFactory extends CloudFactory {
    createCompute() { return new AwsCompute(); }
    createBucket() { return new AwsBucket(); }
}
class GcpCompute extends ComputeInstance {
    vendor() { return 'gcp'; }
    launch(size) { return \`gcp-vm-\${size}\`; }
}
class GcpBucket extends ObjectBucket {
    vendor() { return 'gcp'; }
    attach(name) { return \`gcp-bucket-\${name}\`; }
}
class GcpCloudFactory extends CloudFactory {
    createCompute() { return new GcpCompute(); }
    createBucket() { return new GcpBucket(); }
}
class InfraProvisioner {
    constructor(factory) { this._factory = factory; }
    provision(size, bucketName) {
        const compute = this._factory.createCompute();
        const bucket = this._factory.createBucket();
        return \`\${compute.launch(size)}|\${bucket.attach(bucketName)}\`;
    }
}
module.exports = {
    ComputeInstance, ObjectBucket, CloudFactory,
    AwsCompute, AwsBucket, AwsCloudFactory,
    GcpCompute, GcpBucket, GcpCloudFactory,
    InfraProvisioner,
};
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: concrete coupling + type switch inside InfraProvisioner
        `#include <memory>
#include <string>
class ComputeInstance { public: virtual ~ComputeInstance() = default; virtual std::string vendor() const = 0; virtual std::string launch(const std::string& s) = 0; };
class ObjectBucket { public: virtual ~ObjectBucket() = default; virtual std::string vendor() const = 0; virtual std::string attach(const std::string& n) = 0; };
class CloudFactory { public: virtual ~CloudFactory() = default; virtual std::shared_ptr<ComputeInstance> createCompute() = 0; virtual std::shared_ptr<ObjectBucket> createBucket() = 0; };
class AwsCompute : public ComputeInstance { public: std::string vendor() const override { return "aws"; } std::string launch(const std::string& s) override { return "aws-vm-" + s; } };
class AwsBucket : public ObjectBucket { public: std::string vendor() const override { return "aws"; } std::string attach(const std::string& n) override { return "aws-bucket-" + n; } };
class AwsCloudFactory : public CloudFactory { public: std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<AwsCompute>(); } std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<AwsBucket>(); } };
class GcpCompute : public ComputeInstance { public: std::string vendor() const override { return "gcp"; } std::string launch(const std::string& s) override { return "gcp-vm-" + s; } };
class GcpBucket : public ObjectBucket { public: std::string vendor() const override { return "gcp"; } std::string attach(const std::string& n) override { return "gcp-bucket-" + n; } };
class GcpCloudFactory : public CloudFactory { public: std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<GcpCompute>(); } std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<GcpBucket>(); } };
class InfraProvisioner {
    std::shared_ptr<CloudFactory> factory;
public:
    explicit InfraProvisioner(std::shared_ptr<CloudFactory> f) : factory(std::move(f)) {}
    std::string provision(const std::string& s, const std::string& b) {
        auto v = factory->createCompute()->vendor();
        if (v == "aws") return AwsCompute().launch(s) + "|" + AwsBucket().attach(b);
        else if (v == "gcp") return GcpCompute().launch(s) + "|" + GcpBucket().attach(b);
        return "";
    }
};
`,
        // Mutant 2: cross-family mismatch (GcpCloudFactory returns AwsBucket)
        `#include <memory>
#include <string>
class ComputeInstance { public: virtual ~ComputeInstance() = default; virtual std::string vendor() const = 0; virtual std::string launch(const std::string& s) = 0; };
class ObjectBucket { public: virtual ~ObjectBucket() = default; virtual std::string vendor() const = 0; virtual std::string attach(const std::string& n) = 0; };
class CloudFactory { public: virtual ~CloudFactory() = default; virtual std::shared_ptr<ComputeInstance> createCompute() = 0; virtual std::shared_ptr<ObjectBucket> createBucket() = 0; };
class AwsCompute : public ComputeInstance { public: std::string vendor() const override { return "aws"; } std::string launch(const std::string& s) override { return "aws-vm-" + s; } };
class AwsBucket : public ObjectBucket { public: std::string vendor() const override { return "aws"; } std::string attach(const std::string& n) override { return "aws-bucket-" + n; } };
class AwsCloudFactory : public CloudFactory { public: std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<AwsCompute>(); } std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<AwsBucket>(); } };
class GcpCompute : public ComputeInstance { public: std::string vendor() const override { return "gcp"; } std::string launch(const std::string& s) override { return "gcp-vm-" + s; } };
class GcpBucket : public ObjectBucket { public: std::string vendor() const override { return "gcp"; } std::string attach(const std::string& n) override { return "gcp-bucket-" + n; } };
class GcpCloudFactory : public CloudFactory { public: std::shared_ptr<ComputeInstance> createCompute() override { return std::make_shared<GcpCompute>(); } std::shared_ptr<ObjectBucket> createBucket() override { return std::make_shared<AwsBucket>(); } };
class InfraProvisioner {
    std::shared_ptr<CloudFactory> factory;
public:
    explicit InfraProvisioner(std::shared_ptr<CloudFactory> f) : factory(std::move(f)) {}
    std::string provision(const std::string& s, const std::string& b) {
        return factory->createCompute()->launch(s) + "|" + factory->createBucket()->attach(b);
    }
};
`,
      ],
      python: [
        `from abc import ABC
class ComputeInstance(ABC):
    def vendor(self): raise NotImplementedError
    def launch(self, s): raise NotImplementedError
class ObjectBucket(ABC):
    def vendor(self): raise NotImplementedError
    def attach(self, n): raise NotImplementedError
class CloudFactory(ABC):
    def createCompute(self): raise NotImplementedError
    def createBucket(self): raise NotImplementedError
class AwsCompute(ComputeInstance):
    def vendor(self): return "aws"
    def launch(self, s): return f"aws-vm-{s}"
class AwsBucket(ObjectBucket):
    def vendor(self): return "aws"
    def attach(self, n): return f"aws-bucket-{n}"
class AwsCloudFactory(CloudFactory):
    def createCompute(self): return AwsCompute()
    def createBucket(self): return AwsBucket()
class GcpCompute(ComputeInstance):
    def vendor(self): return "gcp"
    def launch(self, s): return f"gcp-vm-{s}"
class GcpBucket(ObjectBucket):
    def vendor(self): return "gcp"
    def attach(self, n): return f"gcp-bucket-{n}"
class GcpCloudFactory(CloudFactory):
    def createCompute(self): return GcpCompute()
    def createBucket(self): return GcpBucket()
class InfraProvisioner:
    def __init__(self, f): self._factory = f
    def provision(self, s, b):
        v = self._factory.createCompute().vendor()
        if v == "aws": return AwsCompute().launch(s) + "|" + AwsBucket().attach(b)
        elif v == "gcp": return GcpCompute().launch(s) + "|" + GcpBucket().attach(b)
        return ""
`,
        `from abc import ABC, abstractmethod
class ComputeInstance(ABC):
    @abstractmethod
    def vendor(self): raise NotImplementedError
    @abstractmethod
    def launch(self, s): raise NotImplementedError
class ObjectBucket(ABC):
    @abstractmethod
    def vendor(self): raise NotImplementedError
    @abstractmethod
    def attach(self, n): raise NotImplementedError
class CloudFactory(ABC):
    @abstractmethod
    def createCompute(self): raise NotImplementedError
    @abstractmethod
    def createBucket(self): raise NotImplementedError
class AwsCompute(ComputeInstance):
    def vendor(self): return "aws"
    def launch(self, s): return f"aws-vm-{s}"
class AwsBucket(ObjectBucket):
    def vendor(self): return "aws"
    def attach(self, n): return f"aws-bucket-{n}"
class AwsCloudFactory(CloudFactory):
    def createCompute(self): return AwsCompute()
    def createBucket(self): return AwsBucket()
class GcpCompute(ComputeInstance):
    def vendor(self): return "gcp"
    def launch(self, s): return f"gcp-vm-{s}"
class GcpBucket(ObjectBucket):
    def vendor(self): return "gcp"
    def attach(self, n): return f"gcp-bucket-{n}"
class GcpCloudFactory(CloudFactory):
    def createCompute(self): return GcpCompute()
    def createBucket(self): return AwsBucket()
class InfraProvisioner:
    def __init__(self, f): self._factory = f
    def provision(self, s, b):
        return f"{self._factory.createCompute().launch(s)}|{self._factory.createBucket().attach(b)}"
`,
      ],
      java: [
        `interface ComputeInstance { String vendor(); String launch(String s); }
interface ObjectBucket { String vendor(); String attach(String n); }
interface CloudFactory { ComputeInstance createCompute(); ObjectBucket createBucket(); }
class AwsCompute implements ComputeInstance { public String vendor() { return "aws"; } public String launch(String s) { return "aws-vm-" + s; } }
class AwsBucket implements ObjectBucket { public String vendor() { return "aws"; } public String attach(String n) { return "aws-bucket-" + n; } }
class AwsCloudFactory implements CloudFactory { public ComputeInstance createCompute() { return new AwsCompute(); } public ObjectBucket createBucket() { return new AwsBucket(); } }
class GcpCompute implements ComputeInstance { public String vendor() { return "gcp"; } public String launch(String s) { return "gcp-vm-" + s; } }
class GcpBucket implements ObjectBucket { public String vendor() { return "gcp"; } public String attach(String n) { return "gcp-bucket-" + n; } }
class GcpCloudFactory implements CloudFactory { public ComputeInstance createCompute() { return new GcpCompute(); } public ObjectBucket createBucket() { return new GcpBucket(); } }
class InfraProvisioner {
    private final CloudFactory factory;
    public InfraProvisioner(CloudFactory f) { this.factory = f; }
    public String provision(String s, String b) {
        String v = factory.createCompute().vendor();
        if ("aws".equals(v)) return new AwsCompute().launch(s) + "|" + new AwsBucket().attach(b);
        else if ("gcp".equals(v)) return new GcpCompute().launch(s) + "|" + new GcpBucket().attach(b);
        return "";
    }
}
`,
        `interface ComputeInstance { String vendor(); String launch(String s); }
interface ObjectBucket { String vendor(); String attach(String n); }
interface CloudFactory { ComputeInstance createCompute(); ObjectBucket createBucket(); }
class AwsCompute implements ComputeInstance { public String vendor() { return "aws"; } public String launch(String s) { return "aws-vm-" + s; } }
class AwsBucket implements ObjectBucket { public String vendor() { return "aws"; } public String attach(String n) { return "aws-bucket-" + n; } }
class AwsCloudFactory implements CloudFactory { public ComputeInstance createCompute() { return new AwsCompute(); } public ObjectBucket createBucket() { return new AwsBucket(); } }
class GcpCompute implements ComputeInstance { public String vendor() { return "gcp"; } public String launch(String s) { return "gcp-vm-" + s; } }
class GcpBucket implements ObjectBucket { public String vendor() { return "gcp"; } public String attach(String n) { return "gcp-bucket-" + n; } }
class GcpCloudFactory implements CloudFactory { public ComputeInstance createCompute() { return new GcpCompute(); } public ObjectBucket createBucket() { return new AwsBucket(); } }
class InfraProvisioner {
    private final CloudFactory factory;
    public InfraProvisioner(CloudFactory f) { this.factory = f; }
    public String provision(String s, String b) { return factory.createCompute().launch(s) + "|" + factory.createBucket().attach(b); }
}
`,
      ],
      javascript: [
        `'use strict';
class ComputeInstance { vendor() { throw new Error('Abstract'); } launch() { throw new Error('Abstract'); } }
class ObjectBucket { vendor() { throw new Error('Abstract'); } attach() { throw new Error('Abstract'); } }
class CloudFactory { createCompute() { throw new Error('Abstract'); } createBucket() { throw new Error('Abstract'); } }
class AwsCompute extends ComputeInstance { vendor() { return 'aws'; } launch(s) { return \`aws-vm-\${s}\`; } }
class AwsBucket extends ObjectBucket { vendor() { return 'aws'; } attach(n) { return \`aws-bucket-\${n}\`; } }
class AwsCloudFactory extends CloudFactory { createCompute() { return new AwsCompute(); } createBucket() { return new AwsBucket(); } }
class GcpCompute extends ComputeInstance { vendor() { return 'gcp'; } launch(s) { return \`gcp-vm-\${s}\`; } }
class GcpBucket extends ObjectBucket { vendor() { return 'gcp'; } attach(n) { return \`gcp-bucket-\${n}\`; } }
class GcpCloudFactory extends CloudFactory { createCompute() { return new GcpCompute(); } createBucket() { return new GcpBucket(); } }
class InfraProvisioner {
    constructor(f) { this._factory = f; }
    provision(s, b) {
        const v = this._factory.createCompute().vendor();
        if (v === 'aws') return new AwsCompute().launch(s) + '|' + new AwsBucket().attach(b);
        else if (v === 'gcp') return new GcpCompute().launch(s) + '|' + new GcpBucket().attach(b);
        return '';
    }
}
module.exports = { ComputeInstance, ObjectBucket, CloudFactory, AwsCompute, AwsBucket, AwsCloudFactory, GcpCompute, GcpBucket, GcpCloudFactory, InfraProvisioner };
`,
        `'use strict';
class ComputeInstance { vendor() { throw new Error('Abstract'); } launch() { throw new Error('Abstract'); } }
class ObjectBucket { vendor() { throw new Error('Abstract'); } attach() { throw new Error('Abstract'); } }
class CloudFactory { createCompute() { throw new Error('Abstract'); } createBucket() { throw new Error('Abstract'); } }
class AwsCompute extends ComputeInstance { vendor() { return 'aws'; } launch(s) { return \`aws-vm-\${s}\`; } }
class AwsBucket extends ObjectBucket { vendor() { return 'aws'; } attach(n) { return \`aws-bucket-\${n}\`; } }
class AwsCloudFactory extends CloudFactory { createCompute() { return new AwsCompute(); } createBucket() { return new AwsBucket(); } }
class GcpCompute extends ComputeInstance { vendor() { return 'gcp'; } launch(s) { return \`gcp-vm-\${s}\`; } }
class GcpBucket extends ObjectBucket { vendor() { return 'gcp'; } attach(n) { return \`gcp-bucket-\${n}\`; } }
class GcpCloudFactory extends CloudFactory { createCompute() { return new GcpCompute(); } createBucket() { return new AwsBucket(); } }
class InfraProvisioner {
    constructor(f) { this._factory = f; }
    provision(s, b) { return \`\${this._factory.createCompute().launch(s)}|\${this._factory.createBucket().attach(b)}\`; }
}
module.exports = { ComputeInstance, ObjectBucket, CloudFactory, AwsCompute, AwsBucket, AwsCloudFactory, GcpCompute, GcpBucket, GcpCloudFactory, InfraProvisioner };
`,
      ],
    },
    editorial: {
      vi: 'Abstract Factory đóng gói việc tạo từng họ sản phẩm (`AwsCloudFactory`, `GcpCloudFactory`), đảm bảo `InfraProvisioner` không bao giờ ghép nhầm compute và bucket giữa hai nhà cung cấp.',
      en: 'Abstract Factory groups cohesive resource creation inside `AwsCloudFactory` and `GcpCloudFactory`, preventing cross-vendor mismatches inside `InfraProvisioner`.',
    },
  },

  {
    slug: '03-builder-query-pipeline',
    title: 'Builder: Trình dựng truy vấn bất biến',
    difficulty: 'easy',
    tags: ['design-pattern', 'creational', 'builder', 'immutability'],
    statement: {
      vi: 'Trình tạo câu lệnh truy vấn hiện tại cho phép chỉnh trực tiếp các trường của `QuerySpec` và dùng constructor dài dòng. Hãy tái cấu trúc theo **Builder**:\n- `QuerySpec` đóng gói trạng thái (private fields) và cung cấp `toSql()` cùng getters.\n- `QueryBuilder` cung cấp fluent API: `select(cols)`, `fromTable(table)`, `where(cond)`, `limit(n)`, `reset()`, `build()`. `build()` ném lỗi nếu thiếu `table` hoặc `limit < 0`.',
      en: 'Refactor the telescoping query constructor into a fluent **Builder**: encapsulated `QuerySpec` (`toSql()`) and `QueryBuilder` (`select`, `fromTable`, `where`, `limit`, `reset`, `build`) producing independent immutable snapshots.',
    },
    samples: [{ input: { table: 'orders', cols: ['id', 'total'], where: 'total > 100', limit: 10 }, expected: 'SELECT id, total FROM orders WHERE total > 100 LIMIT 10' }],
    testcases: [
      { id: 'case-01', input: { table: 'orders', cols: ['id', 'total'], where: 'total > 100', limit: 10 }, expected: 'SELECT id, total FROM orders WHERE total > 100 LIMIT 10', hidden: false },
      { id: 'case-02', input: { table: 'users' }, expected: 'SELECT * FROM users', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'builder-query-pipeline',
      patternName: 'Builder',
      patternFamily: 'creational',
      antiPattern: { name: 'Telescoping Constructor & Mutable Product', smell: 'Public mutable QuerySpec fields allow inconsistent partial queries' },
      umlGraph: {
        nodes: [
          { id: 'QuerySpec', label: 'QuerySpec' },
          { id: 'QueryBuilder', label: 'QueryBuilder' },
        ],
        edges: [{ from: 'QueryBuilder', to: 'QuerySpec', kind: 'uses' }],
      },
      sequenceSteps: [
        { step: 1, from: 'Director', to: 'QueryBuilder', message: 'select(...).from(...).where(...).limit(...)' },
        { step: 2, from: 'Director', to: 'QueryBuilder', message: 'build() -> immutable QuerySpec' },
      ],
      tradeoffs: {
        pros: ['Separates step-by-step construction from immutable product representation', 'Enforces validation before product creation'],
        cons: ['Extra builder boilerplate for simple structs'],
        whenToUse: 'When constructing complex objects with optional clauses and invariants.',
      },
      structuralRules: [
        {
          id: 'declare-builder-types',
          kind: 'require_declarations',
          classes: ['QuerySpec', 'QueryBuilder'],
          methods: [
            { name: 'toSql', owner: 'QuerySpec' },
            { name: 'fromTable', owner: 'QueryBuilder' },
            { name: 'build', owner: 'QueryBuilder' },
          ],
        },
        {
          id: 'encapsulate-queryspec',
          kind: 'require_encapsulation',
          classesToCheck: ['QuerySpec'],
          requirePrivateFields: true,
          forbiddenPublicFields: ['table', 'columns', 'whereClause', 'limitValue'],
        },
        { id: 'no-type-switch-builder', kind: 'forbid_type_dispatch', targets: ['QueryBuilder'] },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Fluent builder produces exact SQL strings.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
QueryBuilder b;
auto q1 = b.select({"id", "total"}).fromTable("orders").where("total > 100").limit(10).build();
assertEq(q1.toSql(), std::string("SELECT id, total FROM orders WHERE total > 100 LIMIT 10"));
b.reset();
auto q2 = b.fromTable("users").build();
assertEq(q2.toSql(), std::string("SELECT * FROM users"));
`,
            },
            python: `
b = sub.QueryBuilder()
q1 = b.select(["id", "total"]).fromTable("orders").where("total > 100").limit(10).build()
assertEq(q1.toSql(), "SELECT id, total FROM orders WHERE total > 100 LIMIT 10")
b.reset()
q2 = b.fromTable("users").build()
assertEq(q2.toSql(), "SELECT * FROM users")
`,
            java: {
              body: `
QueryBuilder b = new QueryBuilder();
QuerySpec q1 = b.select(Arrays.asList("id", "total")).fromTable("orders").where("total > 100").limit(10).build();
assertEq.accept(q1.toSql(), "SELECT id, total FROM orders WHERE total > 100 LIMIT 10");
b.reset();
QuerySpec q2 = b.fromTable("users").build();
assertEq.accept(q2.toSql(), "SELECT * FROM users");
`,
            },
            javascript: `
const b = new sub.QueryBuilder();
const q1 = b.select(['id', 'total']).fromTable('orders').where('total > 100').limit(10).build();
assertEq(q1.toSql(), 'SELECT id, total FROM orders WHERE total > 100 LIMIT 10');
b.reset();
const q2 = b.fromTable('users').build();
assertEq(q2.toSql(), 'SELECT * FROM users');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Snapshot Isolation & Validation',
          description: 'Builder reset/mutation does not mutate earlier built QuerySpec and rejects missing table.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
QueryBuilder b;
auto snap = b.select({"id"}).fromTable("items").build();
b.fromTable("other").limit(5);
assertEq(snap.toSql(), std::string("SELECT id FROM items"));
b.reset();
bool threw = false;
try { b.build(); } catch (const std::exception&) { threw = true; }
check(threw);
`,
            },
            python: `
b = sub.QueryBuilder()
snap = b.select(["id"]).fromTable("items").build()
b.fromTable("other").limit(5)
assertEq(snap.toSql(), "SELECT id FROM items")
b.reset()
threw = False
try:
    b.build()
except Exception:
    threw = True
check(threw)
`,
            java: {
              body: `
QueryBuilder b = new QueryBuilder();
QuerySpec snap = b.select(Arrays.asList("id")).fromTable("items").build();
b.fromTable("other").limit(5);
assertEq.accept(snap.toSql(), "SELECT id FROM items");
b.reset();
boolean threw = false;
try { b.build(); } catch (RuntimeException e) { threw = true; }
check.accept(threw);
`,
            },
            javascript: `
const b = new sub.QueryBuilder();
const snap = b.select(['id']).fromTable('items').build();
b.fromTable('other').limit(5);
assertEq(snap.toSql(), 'SELECT id FROM items');
b.reset();
let threw = false;
try { b.build(); } catch { threw = true; }
check(threw);
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Director & Custom Builder Extension',
          description: 'External AuditDirector composes with QueryBuilder subclasses without touching candidate code.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class AuditQueryBuilder : public QueryBuilder {
public:
    AuditQueryBuilder& auditActive() { this->where("deleted_at IS NULL"); return *this; }
};
struct AuditDirector {
    static QuerySpec buildRecent(AuditQueryBuilder& b, const std::string& tbl) {
        b.reset().select({"id"}).fromTable(tbl);
        return b.auditActive().limit(25).build();
    }
};
`,
              body: `
AuditQueryBuilder ab;
auto q = AuditDirector::buildRecent(ab, "events");
assertEq(q.toSql(), std::string("SELECT id FROM events WHERE deleted_at IS NULL LIMIT 25"));
auto q2 = ab.reset().fromTable("logs").build();
assertEq(q2.toSql(), std::string("SELECT * FROM logs"));
`,
            },
            python: `
class AuditQueryBuilder(sub.QueryBuilder):
    def auditActive(self):
        return self.where("deleted_at IS NULL")

ab = AuditQueryBuilder()
q = ab.reset().select(["id"]).fromTable("events").auditActive().limit(25).build()
assertEq(q.toSql(), "SELECT id FROM events WHERE deleted_at IS NULL LIMIT 25")
q2 = ab.reset().fromTable("logs").build()
assertEq(q2.toSql(), "SELECT * FROM logs")
`,
            java: {
              decl: `
    static class AuditQueryBuilder extends QueryBuilder {
        public AuditQueryBuilder auditActive() { where("deleted_at IS NULL"); return this; }
    }
`,
              body: `
AuditQueryBuilder ab = new AuditQueryBuilder();
ab.reset().select(Arrays.asList("id")).fromTable("events");
QuerySpec q = ab.auditActive().limit(25).build();
assertEq.accept(q.toSql(), "SELECT id FROM events WHERE deleted_at IS NULL LIMIT 25");
QuerySpec q2 = ab.reset().fromTable("logs").build();
assertEq.accept(q2.toSql(), "SELECT * FROM logs");
`,
            },
            javascript: `
class AuditQueryBuilder extends sub.QueryBuilder {
    auditActive() { return this.where('deleted_at IS NULL'); }
}
const ab = new AuditQueryBuilder();
const q = ab.reset().select(['id']).fromTable('events').auditActive().limit(25).build();
assertEq(q.toSql(), 'SELECT id FROM events WHERE deleted_at IS NULL LIMIT 25');
const q2 = ab.reset().fromTable('logs').build();
assertEq(q2.toSql(), 'SELECT * FROM logs');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <string>
#include <vector>
class QuerySpec {
public:
    std::string table;
    std::vector<std::string> columns;
    std::string whereClause;
    int limitValue = -1;
    std::string toSql() const { return "SELECT * FROM " + table; }
};
class QueryBuilder {
public:
    QuerySpec buildRaw(const std::string& mode, const std::string& tbl) {
        QuerySpec q; q.table = tbl; return q;
    }
};
`,
      python: `class QuerySpec:
    def __init__(self, table="", columns=None, whereClause="", limitValue=-1):
        self.table = table
        self.columns = columns or []
        self.whereClause = whereClause
        self.limitValue = limitValue
    def toSql(self):
        return f"SELECT * FROM {self.table}"

class QueryBuilder:
    def buildRaw(self, table):
        return QuerySpec(table=table)
`,
      java: `import java.util.*;
class QuerySpec {
    public String table;
    public List<String> columns = new ArrayList<>();
    public String whereClause = "";
    public int limitValue = -1;
    public String toSql() { return "SELECT * FROM " + table; }
}
class QueryBuilder {
    public QuerySpec buildRaw(String table) { QuerySpec q = new QuerySpec(); q.table = table; return q; }
}
`,
      javascript: `'use strict';
class QuerySpec {
    constructor(table) { this.table = table; this.columns = []; this.whereClause = ''; this.limitValue = -1; }
    toSql() { return \`SELECT * FROM \${this.table}\`; }
}
class QueryBuilder {
    buildRaw(table) { return new QuerySpec(table); }
}
module.exports = { QuerySpec, QueryBuilder };
`,
    },
    referenceSolutions: {
      cpp: `#include <stdexcept>
#include <string>
#include <vector>

class QuerySpec {
    std::string table_;
    std::vector<std::string> columns_;
    std::string whereClause_;
    int limitValue_;
public:
    QuerySpec(std::string table, std::vector<std::string> columns, std::string whereClause, int limitValue)
        : table_(std::move(table)), columns_(std::move(columns)), whereClause_(std::move(whereClause)), limitValue_(limitValue) {}

    std::string toSql() const {
        std::string cols = "*";
        if (!columns_.empty()) {
            cols.clear();
            for (size_t i = 0; i < columns_.size(); ++i) {
                if (i) cols += ", ";
                cols += columns_[i];
            }
        }
        std::string sql = "SELECT " + cols + " FROM " + table_;
        if (!whereClause_.empty()) sql += " WHERE " + whereClause_;
        if (limitValue_ >= 0) sql += " LIMIT " + std::to_string(limitValue_);
        return sql;
    }
};

class QueryBuilder {
    std::string table_;
    std::vector<std::string> columns_;
    std::string whereClause_;
    int limitValue_ = -1;
public:
    virtual ~QueryBuilder() = default;
    QueryBuilder& reset() {
        table_.clear();
        columns_.clear();
        whereClause_.clear();
        limitValue_ = -1;
        return *this;
    }
    QueryBuilder& select(std::vector<std::string> cols) { columns_ = std::move(cols); return *this; }
    QueryBuilder& fromTable(std::string table) { table_ = std::move(table); return *this; }
    QueryBuilder& where(std::string cond) { whereClause_ = std::move(cond); return *this; }
    QueryBuilder& limit(int n) {
        if (n < 0) throw std::invalid_argument("negative limit");
        limitValue_ = n;
        return *this;
    }
    QuerySpec build() const {
        if (table_.empty()) throw std::logic_error("missing table");
        return QuerySpec(table_, columns_, whereClause_, limitValue_);
    }
};
`,
      python: `class QuerySpec:
    def __init__(self, table, columns, where_clause, limit_value):
        self._table = table
        self._columns = tuple(columns)
        self._where = where_clause
        self._limit = limit_value

    def toSql(self):
        cols = ", ".join(self._columns) if self._columns else "*"
        sql = f"SELECT {cols} FROM {self._table}"
        if self._where:
            sql += f" WHERE {self._where}"
        if self._limit is not None and self._limit >= 0:
            sql += f" LIMIT {self._limit}"
        return sql

class QueryBuilder:
    def __init__(self):
        self.reset()

    def reset(self):
        self._table = ""
        self._columns = []
        self._where = ""
        self._limit = None
        return self

    def select(self, cols):
        self._columns = list(cols)
        return self

    def fromTable(self, table):
        self._table = table
        return self

    def where(self, cond):
        self._where = cond
        return self

    def limit(self, n):
        if n < 0:
            raise ValueError("negative limit")
        self._limit = n
        return self

    def build(self):
        if not self._table:
            raise ValueError("missing table")
        return QuerySpec(self._table, self._columns, self._where, self._limit)
`,
      java: `import java.util.*;

class QuerySpec {
    private final String table;
    private final List<String> columns;
    private final String whereClause;
    private final int limitValue;

    public QuerySpec(String table, List<String> columns, String whereClause, int limitValue) {
        this.table = table;
        this.columns = Collections.unmodifiableList(new ArrayList<>(columns));
        this.whereClause = whereClause;
        this.limitValue = limitValue;
    }

    public String toSql() {
        String cols = columns.isEmpty() ? "*" : String.join(", ", columns);
        StringBuilder sb = new StringBuilder("SELECT ").append(cols).append(" FROM ").append(table);
        if (whereClause != null && !whereClause.isEmpty()) sb.append(" WHERE ").append(whereClause);
        if (limitValue >= 0) sb.append(" LIMIT ").append(limitValue);
        return sb.toString();
    }
}

class QueryBuilder {
    private String table = "";
    private List<String> columns = new ArrayList<>();
    private String whereClause = "";
    private int limitValue = -1;

    public QueryBuilder reset() {
        table = "";
        columns = new ArrayList<>();
        whereClause = "";
        limitValue = -1;
        return this;
    }
    public QueryBuilder select(List<String> cols) { this.columns = new ArrayList<>(cols); return this; }
    public QueryBuilder fromTable(String table) { this.table = table; return this; }
    public QueryBuilder where(String cond) { this.whereClause = cond; return this; }
    public QueryBuilder limit(int n) {
        if (n < 0) throw new IllegalArgumentException("negative limit");
        this.limitValue = n;
        return this;
    }
    public QuerySpec build() {
        if (table == null || table.isEmpty()) throw new IllegalStateException("missing table");
        return new QuerySpec(table, columns, whereClause, limitValue);
    }
}
`,
      javascript: `'use strict';
class QuerySpec {
    constructor(table, columns, whereClause, limitValue) {
        this._table = table;
        this._columns = [...columns];
        this._whereClause = whereClause;
        this._limitValue = limitValue;
        Object.freeze(this._columns);
        Object.freeze(this);
    }
    toSql() {
        const cols = this._columns.length ? this._columns.join(', ') : '*';
        let sql = \`SELECT \${cols} FROM \${this._table}\`;
        if (this._whereClause) sql += \` WHERE \${this._whereClause}\`;
        if (this._limitValue !== null && this._limitValue >= 0) sql += \` LIMIT \${this._limitValue}\`;
        return sql;
    }
}
class QueryBuilder {
    constructor() { this.reset(); }
    reset() {
        this._table = '';
        this._columns = [];
        this._whereClause = '';
        this._limitValue = null;
        return this;
    }
    select(cols) { this._columns = [...cols]; return this; }
    fromTable(table) { this._table = table; return this; }
    where(cond) { this._whereClause = cond; return this; }
    limit(n) {
        if (n < 0) throw new Error('negative limit');
        this._limitValue = n;
        return this;
    }
    build() {
        if (!this._table) throw new Error('missing table');
        return new QuerySpec(this._table, this._columns, this._whereClause, this._limitValue);
    }
}
module.exports = { QuerySpec, QueryBuilder };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: public mutable fields (BROKEN_ENCAPSULATION)
        `#include <string>
#include <vector>
class QuerySpec {
public:
    std::string table;
    std::vector<std::string> columns;
    std::string whereClause;
    int limitValue = -1;
    std::string toSql() const { return "SELECT * FROM " + table; }
};
class QueryBuilder {
    std::string table_;
public:
    QueryBuilder& reset() { table_.clear(); return *this; }
    QueryBuilder& select(std::vector<std::string>) { return *this; }
    QueryBuilder& fromTable(std::string t) { table_ = std::move(t); return *this; }
    QueryBuilder& where(std::string) { return *this; }
    QueryBuilder& limit(int) { return *this; }
    QuerySpec build() const { QuerySpec q; q.table = table_; return q; }
};
`,
        // Mutant 2: encapsulated, but build() doesn't throw on missing table & wrong SQL format
        `#include <string>
#include <vector>
class QuerySpec {
    std::string table_;
public:
    explicit QuerySpec(std::string t) : table_(std::move(t)) {}
    std::string toSql() const { return "SELECT * FROM " + table_; }
};
class QueryBuilder {
    std::string table_;
public:
    virtual ~QueryBuilder() = default;
    QueryBuilder& reset() { table_.clear(); return *this; }
    QueryBuilder& select(std::vector<std::string>) { return *this; }
    QueryBuilder& fromTable(std::string t) { table_ = std::move(t); return *this; }
    QueryBuilder& where(std::string) { return *this; }
    QueryBuilder& limit(int) { return *this; }
    QuerySpec build() const { return QuerySpec(table_); }
};
`,
      ],
      python: [
        `class QuerySpec:
    def __init__(self, table):
        self.table = table
    def toSql(self): return f"SELECT * FROM {self.table}"
class QueryBuilder:
    def __init__(self): self._table = ""
    def reset(self): self._table = ""; return self
    def select(self, c): return self
    def fromTable(self, t): self._table = t; return self
    def where(self, w): return self
    def limit(self, n): return self
    def build(self): return QuerySpec(self._table)
`,
        `class QuerySpec:
    def __init__(self, table):
        self._table = table
    def toSql(self): return f"SELECT * FROM {self._table}"
class QueryBuilder:
    def __init__(self): self._table = ""
    def reset(self): self._table = ""; return self
    def select(self, c): return self
    def fromTable(self, t): self._table = t; return self
    def where(self, w): return self
    def limit(self, n): return self
    def build(self): return QuerySpec(self._table)
`,
      ],
      java: [
        `import java.util.*;
class QuerySpec {
    public String table;
    public QuerySpec(String table) { this.table = table; }
    public String toSql() { return "SELECT * FROM " + table; }
}
class QueryBuilder {
    private String table = "";
    public QueryBuilder reset() { table = ""; return this; }
    public QueryBuilder select(List<String> c) { return this; }
    public QueryBuilder fromTable(String t) { table = t; return this; }
    public QueryBuilder where(String w) { return this; }
    public QueryBuilder limit(int n) { return this; }
    public QuerySpec build() { return new QuerySpec(table); }
}
`,
        `import java.util.*;
class QuerySpec {
    private final String table;
    public QuerySpec(String table) { this.table = table; }
    public String toSql() { return "SELECT * FROM " + table; }
}
class QueryBuilder {
    private String table = "";
    public QueryBuilder reset() { table = ""; return this; }
    public QueryBuilder select(List<String> c) { return this; }
    public QueryBuilder fromTable(String t) { table = t; return this; }
    public QueryBuilder where(String w) { return this; }
    public QueryBuilder limit(int n) { return this; }
    public QuerySpec build() { return new QuerySpec(table); }
}
`,
      ],
      javascript: [
        `'use strict';
class QuerySpec {
    constructor(table) { this.table = table; }
    toSql() { return \`SELECT * FROM \${this.table}\`; }
}
class QueryBuilder {
    constructor() { this._table = ''; }
    reset() { this._table = ''; return this; }
    select() { return this; }
    fromTable(t) { this._table = t; return this; }
    where() { return this; }
    limit() { return this; }
    build() { return new QuerySpec(this._table); }
}
module.exports = { QuerySpec, QueryBuilder };
`,
        `'use strict';
class QuerySpec {
    constructor(table) { this._table = table; }
    toSql() { return \`SELECT * FROM \${this._table}\`; }
}
class QueryBuilder {
    constructor() { this._table = ''; }
    reset() { this._table = ''; return this; }
    select() { return this; }
    fromTable(t) { this._table = t; return this; }
    where() { return this; }
    limit() { return this; }
    build() { return new QuerySpec(this._table); }
}
module.exports = { QuerySpec, QueryBuilder };
`,
      ],
    },
    editorial: {
      vi: 'Builder tách quá trình lắp ráp từng phần khỏi đối tượng kết quả `QuerySpec` bất biến, giúp xác thực đầu vào trước khi tạo snapshot.',
      en: 'Builder isolates incremental assembly from the immutable `QuerySpec` snapshot and validates invariants in `build()`.',
    },
  },

  {
    slug: '04-prototype-sandbox-snapshot',
    title: 'Prototype: Nhân bản sâu môi trường sandbox',
    difficulty: 'medium',
    tags: ['design-pattern', 'creational', 'prototype', 'deep-clone'],
    statement: {
      vi: 'Hệ thống quản lý môi trường sandbox (`SnapshotRegistry`) hiện đang dùng `if/else` tạo cấu hình mẫu và sao chép nông (shallow copy), dẫn đến sửa biến môi trường ở clone này làm hỏng bản gốc.\n\n**Yêu cầu:**\n- Giao diện `EnvironmentPrototype`: `clone()`, `withEnv(key, val)`, `mount(vol)`, `describe()` (`"<name>|env:<sorted k=v>|vols:<sorted vols>"`).\n- `ContainerProfile` đóng gói sâu trạng thái (deep clone khi gọi `clone()`).\n- `SnapshotRegistry`: `register(key, proto)` và `spawn(key)` trả về bản clone độc lập.',
      en: 'Refactor `SnapshotRegistry` to **Prototype**: `EnvironmentPrototype` (`clone`, `withEnv`, `mount`, `describe`), encapsulated `ContainerProfile` performing deep cloning, and `SnapshotRegistry` (`register`, `spawn`) delegating via `clone()`.',
    },
    samples: [{ input: { key: 'node', extraEnv: { PORT: '8080' } }, expected: 'node24|env:NODE_ENV=prod,PORT=8080|vols:/app' }],
    testcases: [
      { id: 'case-01', input: { key: 'node', extraEnv: { PORT: '8080' } }, expected: 'node24|env:NODE_ENV=prod,PORT=8080|vols:/app', hidden: false },
      { id: 'case-02', input: { key: 'py', mount: '/data' }, expected: 'py314|env:PY=1|vols:/app,/data', hidden: true },
    ],
    designPattern: {
      version: 1,
      patternId: 'prototype-sandbox-snapshot',
      patternName: 'Prototype',
      patternFamily: 'creational',
      antiPattern: { name: 'Template Switch & Shallow Copy', smell: 'Registry switches on template key and shares mutable collections across clones' },
      umlGraph: {
        nodes: [
          { id: 'EnvironmentPrototype', label: 'EnvironmentPrototype', stereotype: 'interface' },
          { id: 'ContainerProfile', label: 'ContainerProfile' },
          { id: 'SnapshotRegistry', label: 'SnapshotRegistry' },
        ],
        edges: [
          { from: 'ContainerProfile', to: 'EnvironmentPrototype', kind: 'implements' },
          { from: 'SnapshotRegistry', to: 'EnvironmentPrototype', kind: 'uses' },
        ],
      },
      sequenceSteps: [
        { step: 1, from: 'Client', to: 'SnapshotRegistry', message: 'register(key, prototype)' },
        { step: 2, from: 'Client', to: 'SnapshotRegistry', message: 'spawn(key) -> prototype.clone()' },
      ],
      tradeoffs: {
        pros: ['Avoids subclass explosion when cloning pre-configured graphs', 'Eliminates hardcoding template names in registry'],
        cons: ['Requires disciplined deep-copy implementation for nested collections'],
        whenToUse: 'When creating pre-configured objects via cloning is cheaper or more extensible than factory subclasses.',
      },
      structuralRules: [
        {
          id: 'declare-prototype-types',
          kind: 'require_declarations',
          abstractOrInterface: ['EnvironmentPrototype'],
          classes: ['EnvironmentPrototype', 'ContainerProfile', 'SnapshotRegistry'],
          methods: [
            { name: 'clone', owner: 'EnvironmentPrototype' },
            { name: 'spawn', owner: 'SnapshotRegistry' },
          ],
          minInterfaces: 1,
        },
        { id: 'no-template-switch', kind: 'forbid_type_dispatch', targets: ['SnapshotRegistry'] },
        {
          id: 'registry-decoupled-from-concrete',
          kind: 'forbid_concrete_coupling',
          fromClasses: ['SnapshotRegistry'],
          forbiddenConcretes: ['ContainerProfile'],
        },
        {
          id: 'registry-delegates-clone',
          kind: 'require_delegation',
          fromClasses: ['SnapshotRegistry'],
          collaboratorTypes: ['EnvironmentPrototype'],
          delegatedMethods: ['clone'],
        },
        {
          id: 'encapsulate-profile',
          kind: 'require_encapsulation',
          classesToCheck: ['ContainerProfile'],
          requirePrivateFields: true,
          forbiddenPublicFields: ['env', 'volumes'],
        },
      ],
      phases: {
        phaseA: {
          title: 'Phase A: Functional Parity',
          description: 'Registry spawns prototypes and formats sorted environment/volume descriptions.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
SnapshotRegistry reg;
auto node = std::make_shared<ContainerProfile>("node24");
node->withEnv("NODE_ENV", "prod").mount("/app");
reg.registerPrototype("node", node);
auto c1 = reg.spawn("node");
c1->withEnv("PORT", "8080");
assertEq(c1->describe(), std::string("node24|env:NODE_ENV=prod,PORT=8080|vols:/app"));
assertEq(node->describe(), std::string("node24|env:NODE_ENV=prod|vols:/app"));
`,
            },
            python: `
reg = sub.SnapshotRegistry()
node = sub.ContainerProfile("node24").withEnv("NODE_ENV", "prod").mount("/app")
reg.registerPrototype("node", node)
c1 = reg.spawn("node")
c1.withEnv("PORT", "8080")
assertEq(c1.describe(), "node24|env:NODE_ENV=prod,PORT=8080|vols:/app")
assertEq(node.describe(), "node24|env:NODE_ENV=prod|vols:/app")
`,
            java: {
              body: `
SnapshotRegistry reg = new SnapshotRegistry();
ContainerProfile node = new ContainerProfile("node24");
node.withEnv("NODE_ENV", "prod").mount("/app");
reg.registerPrototype("node", node);
EnvironmentPrototype c1 = reg.spawn("node");
c1.withEnv("PORT", "8080");
assertEq.accept(c1.describe(), "node24|env:NODE_ENV=prod,PORT=8080|vols:/app");
assertEq.accept(node.describe(), "node24|env:NODE_ENV=prod|vols:/app");
`,
            },
            javascript: `
const reg = new sub.SnapshotRegistry();
const node = new sub.ContainerProfile('node24').withEnv('NODE_ENV', 'prod').mount('/app');
reg.registerPrototype('node', node);
const c1 = reg.spawn('node');
c1.withEnv('PORT', '8080');
assertEq(c1.describe(), 'node24|env:NODE_ENV=prod,PORT=8080|vols:/app');
assertEq(node.describe(), 'node24|env:NODE_ENV=prod|vols:/app');
`,
          },
        },
        phaseB: {
          title: 'Phase B: Deep-Clone Isolation Invariant',
          description: 'Mutating spawned clones never leaks to prototype or sibling clones.',
          totalCount: 2,
          driver: {
            cpp: {
              body: `
SnapshotRegistry reg;
auto base = std::make_shared<ContainerProfile>("py314");
base->withEnv("PY", "1").mount("/app");
reg.registerPrototype("py", base);
auto a = reg.spawn("py");
auto b = reg.spawn("py");
a->mount("/data");
a->withEnv("SECRET", "x");
assertEq(b->describe(), std::string("py314|env:PY=1|vols:/app"));
assertEq(base->describe(), std::string("py314|env:PY=1|vols:/app"));
`,
            },
            python: `
reg = sub.SnapshotRegistry()
base = sub.ContainerProfile("py314").withEnv("PY", "1").mount("/app")
reg.registerPrototype("py", base)
a = reg.spawn("py")
b = reg.spawn("py")
a.mount("/data").withEnv("SECRET", "x")
assertEq(b.describe(), "py314|env:PY=1|vols:/app")
assertEq(base.describe(), "py314|env:PY=1|vols:/app")
`,
            java: {
              body: `
SnapshotRegistry reg = new SnapshotRegistry();
ContainerProfile base = new ContainerProfile("py314");
base.withEnv("PY", "1").mount("/app");
reg.registerPrototype("py", base);
EnvironmentPrototype a = reg.spawn("py");
EnvironmentPrototype b = reg.spawn("py");
a.mount("/data").withEnv("SECRET", "x");
assertEq.accept(b.describe(), "py314|env:PY=1|vols:/app");
assertEq.accept(base.describe(), "py314|env:PY=1|vols:/app");
`,
            },
            javascript: `
const reg = new sub.SnapshotRegistry();
const base = new sub.ContainerProfile('py314').withEnv('PY', '1').mount('/app');
reg.registerPrototype('py', base);
const a = reg.spawn('py');
const b = reg.spawn('py');
a.mount('/data').withEnv('SECRET', 'x');
assertEq(b.describe(), 'py314|env:PY=1|vols:/app');
assertEq(base.describe(), 'py314|env:PY=1|vols:/app');
`,
          },
        },
        phaseC: {
          title: 'Phase C: OCP Extensibility Probe',
          description: 'Registers a custom WasmProfile prototype into SnapshotRegistry.',
          totalCount: 2,
          harness: {
            cpp: {
              decl: `
class WasmProfile : public EnvironmentPrototype {
    std::string tag;
    std::string cap = "wasi";
public:
    explicit WasmProfile(std::string t) : tag(std::move(t)) {}
    std::shared_ptr<EnvironmentPrototype> clone() const override {
        return std::make_shared<WasmProfile>(*this);
    }
    EnvironmentPrototype& withEnv(const std::string& k, const std::string& v) override {
        cap += "," + k + "=" + v;
        return *this;
    }
    EnvironmentPrototype& mount(const std::string&) override { return *this; }
    std::string describe() const override { return tag + "|" + cap; }
};
`,
              body: `
SnapshotRegistry reg;
reg.registerPrototype("wasm", std::make_shared<WasmProfile>("wasm1"));
auto w1 = reg.spawn("wasm");
auto w2 = reg.spawn("wasm");
w1->withEnv("MEM", "64M");
assertEq(w1->describe(), std::string("wasm1|wasi,MEM=64M"));
assertEq(w2->describe(), std::string("wasm1|wasi"));
`,
            },
            python: `
class WasmProfile(sub.EnvironmentPrototype):
    def __init__(self, tag, cap="wasi"):
        self._tag = tag
        self._cap = cap
    def clone(self): return WasmProfile(self._tag, self._cap)
    def withEnv(self, k, v):
        self._cap += f",{k}={v}"
        return self
    def mount(self, v): return self
    def describe(self): return f"{self._tag}|{self._cap}"

reg = sub.SnapshotRegistry()
reg.registerPrototype("wasm", WasmProfile("wasm1"))
w1, w2 = reg.spawn("wasm"), reg.spawn("wasm")
w1.withEnv("MEM", "64M")
assertEq(w1.describe(), "wasm1|wasi,MEM=64M")
assertEq(w2.describe(), "wasm1|wasi")
`,
            java: {
              decl: `
    static class WasmProfile implements EnvironmentPrototype {
        private final String tag;
        private String cap;
        WasmProfile(String tag, String cap) { this.tag = tag; this.cap = cap; }
        public EnvironmentPrototype clone() { return new WasmProfile(tag, cap); }
        public EnvironmentPrototype withEnv(String k, String v) { cap += "," + k + "=" + v; return this; }
        public EnvironmentPrototype mount(String vol) { return this; }
        public String describe() { return tag + "|" + cap; }
    }
`,
              body: `
SnapshotRegistry reg = new SnapshotRegistry();
reg.registerPrototype("wasm", new WasmProfile("wasm1", "wasi"));
EnvironmentPrototype w1 = reg.spawn("wasm");
EnvironmentPrototype w2 = reg.spawn("wasm");
w1.withEnv("MEM", "64M");
assertEq.accept(w1.describe(), "wasm1|wasi,MEM=64M");
assertEq.accept(w2.describe(), "wasm1|wasi");
`,
            },
            javascript: `
class WasmProfile extends sub.EnvironmentPrototype {
    constructor(tag, cap = 'wasi') { super(); this._tag = tag; this._cap = cap; }
    clone() { return new WasmProfile(this._tag, this._cap); }
    withEnv(k, v) { this._cap += \`,\${k}=\${v}\`; return this; }
    mount() { return this; }
    describe() { return \`\${this._tag}|\${this._cap}\`; }
}
const reg = new sub.SnapshotRegistry();
reg.registerPrototype('wasm', new WasmProfile('wasm1'));
const w1 = reg.spawn('wasm');
const w2 = reg.spawn('wasm');
w1.withEnv('MEM', '64M');
assertEq(w1.describe(), 'wasm1|wasi,MEM=64M');
assertEq(w2.describe(), 'wasm1|wasi');
`,
          },
        },
      },
    },
    starterCode: {
      cpp: `#include <map>
#include <string>
#include <vector>
class ContainerProfile {
public:
    std::string name;
    std::map<std::string, std::string> env;
    std::vector<std::string> volumes;
};
class SnapshotRegistry {
public:
    ContainerProfile spawn(const std::string& key) {
        if (key == "node") { ContainerProfile p; p.name = "node24"; return p; }
        else { ContainerProfile p; p.name = "py314"; return p; }
    }
};
`,
      python: `class ContainerProfile:
    def __init__(self, name):
        self.name = name
        self.env = {}
        self.volumes = []
class SnapshotRegistry:
    def spawn(self, key):
        if key == "node": return ContainerProfile("node24")
        elif key == "py": return ContainerProfile("py314")
        raise KeyError(key)
`,
      java: `import java.util.*;
class ContainerProfile {
    public String name;
    public Map<String, String> env = new TreeMap<>();
    public List<String> volumes = new ArrayList<>();
}
class SnapshotRegistry {
    public ContainerProfile spawn(String key) {
        if ("node".equals(key)) return new ContainerProfile();
        else return new ContainerProfile();
    }
}
`,
      javascript: `'use strict';
class ContainerProfile {
    constructor(name) { this.name = name; this.env = {}; this.volumes = []; }
}
class SnapshotRegistry {
    spawn(key) {
        if (key === 'node') return new ContainerProfile('node24');
        else if (key === 'py') return new ContainerProfile('py314');
        throw new Error('unknown');
    }
}
module.exports = { ContainerProfile, SnapshotRegistry };
`,
    },
    referenceSolutions: {
      cpp: `#include <algorithm>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

class EnvironmentPrototype {
public:
    virtual ~EnvironmentPrototype() = default;
    virtual std::shared_ptr<EnvironmentPrototype> clone() const = 0;
    virtual EnvironmentPrototype& withEnv(const std::string& k, const std::string& v) = 0;
    virtual EnvironmentPrototype& mount(const std::string& vol) = 0;
    virtual std::string describe() const = 0;
};

class ContainerProfile : public EnvironmentPrototype {
    std::string name_;
    std::map<std::string, std::string> env_;
    std::vector<std::string> volumes_;
public:
    explicit ContainerProfile(std::string name) : name_(std::move(name)) {}
    std::shared_ptr<EnvironmentPrototype> clone() const override {
        auto copy = std::make_shared<ContainerProfile>(name_);
        copy->env_ = env_;
        copy->volumes_ = volumes_;
        return copy;
    }
    EnvironmentPrototype& withEnv(const std::string& k, const std::string& v) override {
        env_[k] = v;
        return *this;
    }
    EnvironmentPrototype& mount(const std::string& vol) override {
        volumes_.push_back(vol);
        return *this;
    }
    std::string describe() const override {
        std::string envStr;
        bool first = true;
        for (const auto& [k, v] : env_) {
            if (!first) envStr += ",";
            first = false;
            envStr += k + "=" + v;
        }
        auto vols = volumes_;
        std::sort(vols.begin(), vols.end());
        std::string volStr;
        for (size_t i = 0; i < vols.size(); ++i) {
            if (i) volStr += ",";
            volStr += vols[i];
        }
        return name_ + "|env:" + envStr + "|vols:" + volStr;
    }
};

class SnapshotRegistry {
    std::unordered_map<std::string, std::shared_ptr<EnvironmentPrototype>> prototypes_;
public:
    void registerPrototype(const std::string& key, std::shared_ptr<EnvironmentPrototype> proto) {
        prototypes_[key] = std::move(proto);
    }
    std::shared_ptr<EnvironmentPrototype> spawn(const std::string& key) const {
        auto it = prototypes_.find(key);
        if (it == prototypes_.end()) throw std::runtime_error("unknown prototype");
        return it->second->clone();
    }
};
`,
      python: `from abc import ABC, abstractmethod

class EnvironmentPrototype(ABC):
    @abstractmethod
    def clone(self): raise NotImplementedError
    @abstractmethod
    def withEnv(self, k, v): raise NotImplementedError
    @abstractmethod
    def mount(self, vol): raise NotImplementedError
    @abstractmethod
    def describe(self): raise NotImplementedError

class ContainerProfile(EnvironmentPrototype):
    def __init__(self, name, env=None, volumes=None):
        self._name = name
        self._env = dict(env or {})
        self._volumes = list(volumes or [])

    def clone(self):
        return ContainerProfile(self._name, dict(self._env), list(self._volumes))

    def withEnv(self, k, v):
        self._env[k] = v
        return self

    def mount(self, vol):
        self._volumes.append(vol)
        return self

    def describe(self):
        env_s = ",".join(f"{k}={self._env[k]}" for k in sorted(self._env))
        vol_s = ",".join(sorted(self._volumes))
        return f"{self._name}|env:{env_s}|vols:{vol_s}"

class SnapshotRegistry:
    def __init__(self):
        self._prototypes = {}

    def registerPrototype(self, key, proto):
        self._prototypes[key] = proto

    def spawn(self, key):
        if key not in self._prototypes:
            raise KeyError(key)
        return self._prototypes[key].clone()
`,
      java: `import java.util.*;

interface EnvironmentPrototype {
    EnvironmentPrototype clone();
    EnvironmentPrototype withEnv(String k, String v);
    EnvironmentPrototype mount(String vol);
    String describe();
}

class ContainerProfile implements EnvironmentPrototype {
    private final String name;
    private final Map<String, String> env;
    private final List<String> volumes;

    public ContainerProfile(String name) {
        this.name = name;
        this.env = new TreeMap<>();
        this.volumes = new ArrayList<>();
    }
    private ContainerProfile(String name, Map<String, String> env, List<String> volumes) {
        this.name = name;
        this.env = new TreeMap<>(env);
        this.volumes = new ArrayList<>(volumes);
    }
    public EnvironmentPrototype clone() {
        return new ContainerProfile(name, env, volumes);
    }
    public EnvironmentPrototype withEnv(String k, String v) { env.put(k, v); return this; }
    public EnvironmentPrototype mount(String vol) { volumes.add(vol); return this; }
    public String describe() {
        List<String> e = new ArrayList<>();
        for (Map.Entry<String, String> entry : env.entrySet()) e.add(entry.getKey() + "=" + entry.getValue());
        List<String> v = new ArrayList<>(volumes);
        Collections.sort(v);
        return name + "|env:" + String.join(",", e) + "|vols:" + String.join(",", v);
    }
}

class SnapshotRegistry {
    private final Map<String, EnvironmentPrototype> prototypes = new HashMap<>();
    public void registerPrototype(String key, EnvironmentPrototype proto) { prototypes.put(key, proto); }
    public EnvironmentPrototype spawn(String key) {
        EnvironmentPrototype proto = prototypes.get(key);
        if (proto == null) throw new IllegalArgumentException("unknown prototype");
        return proto.clone();
    }
}
`,
      javascript: `'use strict';
class EnvironmentPrototype {
    clone() { throw new Error('Abstract'); }
    withEnv() { throw new Error('Abstract'); }
    mount() { throw new Error('Abstract'); }
    describe() { throw new Error('Abstract'); }
}
class ContainerProfile extends EnvironmentPrototype {
    constructor(name, env = {}, volumes = []) {
        super();
        this._name = name;
        this._env = { ...env };
        this._volumes = [...volumes];
    }
    clone() { return new ContainerProfile(this._name, { ...this._env }, [...this._volumes]); }
    withEnv(k, v) { this._env[k] = v; return this; }
    mount(vol) { this._volumes.push(vol); return this; }
    describe() {
        const envStr = Object.keys(this._env).sort().map((k) => \`\${k}=\${this._env[k]}\`).join(',');
        const volStr = [...this._volumes].sort().join(',');
        return \`\${this._name}|env:\${envStr}|vols:\${volStr}\`;
    }
}
class SnapshotRegistry {
    constructor() { this._prototypes = new Map(); }
    registerPrototype(key, proto) { this._prototypes.set(key, proto); }
    spawn(key) {
        const proto = this._prototypes.get(key);
        if (!proto) throw new Error('unknown prototype');
        return proto.clone();
    }
}
module.exports = { EnvironmentPrototype, ContainerProfile, SnapshotRegistry };
`,
    },
    mutantSolutions: {
      cpp: [
        // Mutant 1: public fields + shallow pointer return (fails encapsulation & isolation)
        `#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>
class EnvironmentPrototype { public: virtual ~EnvironmentPrototype() = default; virtual std::shared_ptr<EnvironmentPrototype> clone() const = 0; virtual EnvironmentPrototype& withEnv(const std::string&, const std::string&) = 0; virtual EnvironmentPrototype& mount(const std::string&) = 0; virtual std::string describe() const = 0; };
class ContainerProfile : public EnvironmentPrototype {
public:
    std::string name;
    std::map<std::string, std::string> env;
    std::vector<std::string> volumes;
    explicit ContainerProfile(std::string n) : name(std::move(n)) {}
    std::shared_ptr<EnvironmentPrototype> clone() const override { return std::make_shared<ContainerProfile>(*this); }
    EnvironmentPrototype& withEnv(const std::string& k, const std::string& v) override { env[k] = v; return *this; }
    EnvironmentPrototype& mount(const std::string& vol) override { volumes.push_back(vol); return *this; }
    std::string describe() const override { return name; }
};
class SnapshotRegistry {
    std::unordered_map<std::string, std::shared_ptr<EnvironmentPrototype>> map;
public:
    void registerPrototype(const std::string& k, std::shared_ptr<EnvironmentPrototype> p) { map[k] = p; }
    std::shared_ptr<EnvironmentPrototype> spawn(const std::string& k) const { return map.at(k)->clone(); }
};
`,
        // Mutant 2: encapsulated, but clone() shares mutable vector/map via shared_ptr (fails Phase B isolation!)
        `#include <algorithm>
#include <map>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>
class EnvironmentPrototype { public: virtual ~EnvironmentPrototype() = default; virtual std::shared_ptr<EnvironmentPrototype> clone() const = 0; virtual EnvironmentPrototype& withEnv(const std::string&, const std::string&) = 0; virtual EnvironmentPrototype& mount(const std::string&) = 0; virtual std::string describe() const = 0; };
class ContainerProfile : public EnvironmentPrototype {
    std::string name_;
    std::shared_ptr<std::map<std::string, std::string>> env_;
    std::shared_ptr<std::vector<std::string>> volumes_;
public:
    explicit ContainerProfile(std::string n)
        : name_(std::move(n)), env_(std::make_shared<std::map<std::string, std::string>>()), volumes_(std::make_shared<std::vector<std::string>>()) {}
    std::shared_ptr<EnvironmentPrototype> clone() const override { return std::make_shared<ContainerProfile>(*this); }
    EnvironmentPrototype& withEnv(const std::string& k, const std::string& v) override { (*env_)[k] = v; return *this; }
    EnvironmentPrototype& mount(const std::string& vol) override { volumes_->push_back(vol); return *this; }
    std::string describe() const override { return name_; }
};
class SnapshotRegistry {
    std::unordered_map<std::string, std::shared_ptr<EnvironmentPrototype>> map;
public:
    void registerPrototype(const std::string& k, std::shared_ptr<EnvironmentPrototype> p) { map[k] = p; }
    std::shared_ptr<EnvironmentPrototype> spawn(const std::string& k) const { return map.at(k)->clone(); }
};
`,
      ],
      python: [
        `from abc import ABC
class EnvironmentPrototype(ABC):
    def clone(self): raise NotImplementedError
    def withEnv(self, k, v): raise NotImplementedError
    def mount(self, vol): raise NotImplementedError
    def describe(self): raise NotImplementedError
class ContainerProfile(EnvironmentPrototype):
    def __init__(self, name):
        self.name = name
        self.env = {}
        self.volumes = []
    def clone(self):
        c = ContainerProfile(self.name)
        c.env = self.env
        c.volumes = self.volumes
        return c
    def withEnv(self, k, v): self.env[k] = v; return self
    def mount(self, v): self.volumes.append(v); return self
    def describe(self): return self.name
class SnapshotRegistry:
    def __init__(self): self._p = {}
    def registerPrototype(self, k, p): self._p[k] = p
    def spawn(self, k): return self._p[k].clone()
`,
        `from abc import ABC, abstractmethod
class EnvironmentPrototype(ABC):
    @abstractmethod
    def clone(self): raise NotImplementedError
    @abstractmethod
    def withEnv(self, k, v): raise NotImplementedError
    @abstractmethod
    def mount(self, vol): raise NotImplementedError
    @abstractmethod
    def describe(self): raise NotImplementedError
class ContainerProfile(EnvironmentPrototype):
    def __init__(self, name, env=None, volumes=None):
        self._name = name
        self._env = {} if env is None else env
        self._volumes = [] if volumes is None else volumes
    def clone(self): return ContainerProfile(self._name, self._env, self._volumes)
    def withEnv(self, k, v): self._env[k] = v; return self
    def mount(self, v): self._volumes.append(v); return self
    def describe(self):
        return f"{self._name}|env:{','.join(f'{k}={self._env[k]}' for k in sorted(self._env))}|vols:{','.join(sorted(self._volumes))}"
class SnapshotRegistry:
    def __init__(self): self._p = {}
    def registerPrototype(self, k, p): self._p[k] = p
    def spawn(self, k): return self._p[k].clone()
`,
      ],
      java: [
        `import java.util.*;
interface EnvironmentPrototype { EnvironmentPrototype clone(); EnvironmentPrototype withEnv(String k, String v); EnvironmentPrototype mount(String vol); String describe(); }
class ContainerProfile implements EnvironmentPrototype {
    public String name;
    public Map<String, String> env = new TreeMap<>();
    public List<String> volumes = new ArrayList<>();
    public ContainerProfile(String n) { this.name = n; }
    public EnvironmentPrototype clone() { return this; }
    public EnvironmentPrototype withEnv(String k, String v) { env.put(k, v); return this; }
    public EnvironmentPrototype mount(String v) { volumes.add(v); return this; }
    public String describe() { return name; }
}
class SnapshotRegistry {
    private final Map<String, EnvironmentPrototype> p = new HashMap<>();
    public void registerPrototype(String k, EnvironmentPrototype pr) { p.put(k, pr); }
    public EnvironmentPrototype spawn(String k) { return p.get(k).clone(); }
}
`,
        `import java.util.*;
interface EnvironmentPrototype { EnvironmentPrototype clone(); EnvironmentPrototype withEnv(String k, String v); EnvironmentPrototype mount(String vol); String describe(); }
class ContainerProfile implements EnvironmentPrototype {
    private final String name;
    private final Map<String, String> env;
    private final List<String> volumes;
    public ContainerProfile(String n) { this.name = n; this.env = new TreeMap<>(); this.volumes = new ArrayList<>(); }
    private ContainerProfile(String n, Map<String, String> e, List<String> v) { this.name = n; this.env = e; this.volumes = v; }
    public EnvironmentPrototype clone() { return new ContainerProfile(name, env, volumes); }
    public EnvironmentPrototype withEnv(String k, String v) { env.put(k, v); return this; }
    public EnvironmentPrototype mount(String v) { volumes.add(v); return this; }
    public String describe() {
        List<String> e = new ArrayList<>();
        for (Map.Entry<String, String> entry : env.entrySet()) e.add(entry.getKey() + "=" + entry.getValue());
        List<String> v = new ArrayList<>(volumes); Collections.sort(v);
        return name + "|env:" + String.join(",", e) + "|vols:" + String.join(",", v);
    }
}
class SnapshotRegistry {
    private final Map<String, EnvironmentPrototype> p = new HashMap<>();
    public void registerPrototype(String k, EnvironmentPrototype pr) { p.put(k, pr); }
    public EnvironmentPrototype spawn(String k) { return p.get(k).clone(); }
}
`,
      ],
      javascript: [
        `'use strict';
class EnvironmentPrototype { clone() {} withEnv() {} mount() {} describe() {} }
class ContainerProfile extends EnvironmentPrototype {
    constructor(n) { super(); this.name = n; this.env = {}; this.volumes = []; }
    clone() { return this; }
    withEnv(k, v) { this.env[k] = v; return this; }
    mount(v) { this.volumes.push(v); return this; }
    describe() { return this.name; }
}
class SnapshotRegistry {
    constructor() { this._p = new Map(); }
    registerPrototype(k, p) { this._p.set(k, p); }
    spawn(k) { return this._p.get(k).clone(); }
}
module.exports = { EnvironmentPrototype, ContainerProfile, SnapshotRegistry };
`,
        `'use strict';
class EnvironmentPrototype { clone() { throw new Error('Abstract'); } withEnv() {} mount() {} describe() {} }
class ContainerProfile extends EnvironmentPrototype {
    constructor(n, env = {}, vols = []) { super(); this._name = n; this._env = env; this._volumes = vols; }
    clone() { return new ContainerProfile(this._name, this._env, this._volumes); }
    withEnv(k, v) { this._env[k] = v; return this; }
    mount(v) { this._volumes.push(v); return this; }
    describe() {
        const e = Object.keys(this._env).sort().map((k) => \`\${k}=\${this._env[k]}\`).join(',');
        return \`\${this._name}|env:\${e}|vols:\${[...this._volumes].sort().join(',')}\`;
    }
}
class SnapshotRegistry {
    constructor() { this._p = new Map(); }
    registerPrototype(k, p) { this._p.set(k, p); }
    spawn(k) { return this._p.get(k).clone(); }
}
module.exports = { EnvironmentPrototype, ContainerProfile, SnapshotRegistry };
`,
      ],
    },
    editorial: {
      vi: 'Prototype ủy quyền việc nhân bản cho `clone()`, đảm bảo bản sao chép sâu mọi collection bên trong `ContainerProfile` để tránh đột biến chéo.',
      en: 'Prototype delegates object creation to `clone()` with deep-copied internal collections so spawned instances never share mutable state.',
    },
  },
];
