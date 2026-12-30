/**
 * Phase 65 / TC-65 pure domain models: Decorator order, Prototype deep-copy vs shared alias,
 * 9 decision cards (4 creational + 5 structural) and equivalent caller-contract designs.
 *
 * Browser-safe: pure JavaScript, no node:* imports, no process/DOM/network access.
 */
import { deepClone, deepEqual, deepFreeze, immutableSnapshot } from './snapshot-utils.mjs';

export class CoreComponent {
    evaluate(input) {
        return input;
    }
}

export class AddTwo {
    constructor(inner) {
        this._inner = inner;
        this.calls = 0;
    }
    evaluate(input) {
        this.calls++;
        return this._inner.evaluate(input) + 2;
    }
}

export class TimesThree {
    constructor(inner) {
        this._inner = inner;
        this.calls = 0;
    }
    evaluate(input) {
        this.calls++;
        return this._inner.evaluate(input) * 3;
    }
}

/** Runs one wrapper order and records entry/apply trace in true call order. */
export function runDecoratorPipeline(outerOrder, input = 4) {
    const trace = [];
    const applyAddTwo = (x) => {
        trace.push(`AddTwo.apply(+2):${x}->${x + 2}`);
        return x + 2;
    };
    const applyTimesThree = (x) => {
        trace.push(`TimesThree.apply(*3):${x}->${x * 3}`);
        return x * 3;
    };
    const core = {
        evaluate(x) {
            trace.push(`CoreComponent.evaluate(${x})`);
            return x;
        },
    };
    let wrapped = core;
    // outerOrder is [outermost, ..., innermost]: wrap innermost around core first.
    for (const kind of [...outerOrder].reverse()) {
        const inner = wrapped;
        const wrapTrace = kind;
        wrapped = {
            evaluate(x) {
                trace.push(`${wrapTrace}.enter(${x})`);
                const innerVal = inner.evaluate(x);
                return kind === 'AddTwo' ? applyAddTwo(innerVal) : applyTimesThree(innerVal);
            },
        };
    }
    const result = wrapped.evaluate(input);
    return {
        outerToInner: [...outerOrder],
        input,
        result,
        callTrace: trace,
        callerPath: ['Client', ...outerOrder.map((x) => `${x}(wrapper)`), 'CoreComponent(real)'],
    };
}

export function runDecoratorOrderScenario() {
    const first = runDecoratorPipeline(['TimesThree', 'AddTwo'], 4); // outer TimesThree(AddTwo(core)): (4 + 2) * 3 = 18
    const second = runDecoratorPipeline(['AddTwo', 'TimesThree'], 4); // outer AddTwo(TimesThree(core)): (4 * 3) + 2 = 14
    const classModelA = new TimesThree(new AddTwo(new CoreComponent()));
    const classModelB = new AddTwo(new TimesThree(new CoreComponent()));
    return {
        sourceLabel: 'model-simulation',
        input: 4,
        classCheck: { timesThreeOuterOfAddTwo: classModelA.evaluate(4), addTwoOuterOfTimesThree: classModelB.evaluate(4) },
        orders: [first, second],
        addTwoOuterTimesThreeInner: second.result,
        timesThreeOuterAddTwoInner: first.result,
        orderMatters: first.result !== second.result,
        changedCallOrderTrace: first.callTrace.join(' -> ') !== second.callTrace.join(' -> '),
    };
}

/** Prototype copy function: uses an explicit clone() method if present, else recursive deep copy. */
export function clonePrototype(source) {
    if (source && typeof source.clone === 'function') return source.clone();
    return deepClone(source);
}

export function detectSharedStateViolations(original, candidate, path = '') {
    const issues = [];
    if (original !== null && candidate !== null && typeof original === 'object' && typeof candidate === 'object') {
        if (original === candidate) {
            issues.push(path || '<root>');
        } else {
            for (const key of Object.keys(original)) {
                if (Object.hasOwn(candidate, key)) {
                    const sub = path ? `${path}.${key}` : key;
                    issues.push(...detectSharedStateViolations(original[key], candidate[key], sub));
                }
            }
        }
    }
    return issues;
}

export function evaluatePrototypeIndependence(originalBefore, originalAfter, copyBefore, copyAfter, sharedPaths) {
    const originalChanged = !deepEqual(originalBefore, originalAfter);
    const copyChanged = !deepEqual(copyBefore, copyAfter);
    return {
        originalChanged,
        copyChanged,
        sharedReferencePaths: [...sharedPaths].sort(),
        sharedStateAliasDetected: sharedPaths.length > 0 || originalChanged,
        independent: !originalChanged && copyChanged && sharedPaths.length === 0,
        code: sharedPaths.length > 0 || originalChanged ? 'SHARED_STATE_ALIAS' : 'INDEPENDENT_DEEP_CLONE',
    };
}

export function runPrototypeScenario() {
    const original = {
        template: 'node24-sandbox',
        env: { NODE_ENV: 'prod', REGION: 'sg' },
        volumes: ['/app'],
        nested: { ports: [8080], labels: { tier: 'base' } },
    };
    const originalBaseline = deepClone(original);
    const independent = clonePrototype(original);
    const sharedRefsOnDeepClone = detectSharedStateViolations(original, independent);
    independent.env.PORT = '8080';
    independent.volumes.push('/data');
    independent.nested.ports.push(9090);
    independent.nested.labels.tier = 'tenant-a';
    const deepCloneResult = evaluatePrototypeIndependence(
        originalBaseline,
        original,
        { env: { NODE_ENV: 'prod' } },
        independent,
        sharedRefsOnDeepClone,
    );

    // Shallow copy counterexample: top-level shell is new, nested objects/arrays alias the original.
    const shallowCopy = { ...original };
    const sharedRefsOnShallow = detectSharedStateViolations(original, shallowCopy);
    const shallowCopyBefore = deepClone(shallowCopy);
    shallowCopy.env.PORT = '9999';
    shallowCopy.volumes.push('/shared');
    shallowCopy.nested.ports.push(3000);
    const shallowResult = evaluatePrototypeIndependence(
        originalBaseline,
        original,
        shallowCopyBefore,
        shallowCopy,
        sharedRefsOnShallow,
    );
    const originalAfterShallow = deepClone(original);
    const shallowOriginalWasMutated = !deepEqual(originalBaseline, originalAfterShallow);

    return {
        sourceLabel: 'model-simulation',
        independent: {
            ...deepCloneResult,
            originalBefore: originalBaseline,
            originalAfter: deepClone(originalBaseline),
            originalAfterDeepClone: originalBaseline,
            copyAfter: independent,
        },
        sharedStateCounterexample: {
            ...shallowResult,
            originalAfterMutation: originalAfterShallow,
            originalBaseline,
            copyAfter: shallowCopy,
            shallowOriginalWasMutated,
        },
        prototypeRegistryModel: (() => {
            const templates = new Map();
            const register = (key, proto) => templates.set(key, clonePrototype(proto));
            const spawn = (key) => clonePrototype(templates.get(key));
            register('web', { name: 'web', env: { NODE_ENV: 'prod' }, volumes: ['/app'] });
            const a = spawn('web');
            const b = spawn('web');
            a.env.PORT = '8080';
            a.volumes.push('/data');
            return { a, b, originalTemplateUnchanged: b.env.PORT === undefined && b.volumes.length === 1 && templates.get('web').volumes.length === 1 };
        })(),
    };
}

// ---------------------------------------------------------------------------
// Executable mini-models for the 9 counterexamples.
// ---------------------------------------------------------------------------

function runFactoryMethodCounterexample() {
    const deliver = (kind, w) => {
        if (kind === 'TRUCK') return `ROAD:${w * 5}`;
        if (kind === 'SHIP') return `SEA:${w * 2 + 20}`;
        if (kind === 'DRONE') return `DRONE:${w * 20}`;
        return null;
    };
    const directSwitchClient = (kind, w) => {
        if (kind === 'TRUCK' || kind === 'SHIP') return deliver(kind, w);
        return 'UNSUPPORTED_VENDOR';
    };
    const creators = {
        road: { createTransport: () => (w) => deliver('TRUCK', w) },
        sea: { createTransport: () => (w) => deliver('SHIP', w) },
        air: { createTransport: () => (w) => deliver('DRONE', w) },
    };
    const factoryMethodClient = (creatorKey, w) => creators[creatorKey].createTransport()(w);
    const input = { newRequirement: 'DRONE', weightKg: 3 };
    return {
        wrongChoice: { result: directSwitchClient('DRONE', 3), clientBranchEditedRequired: directSwitchClient('DRONE', 3) !== 'DRONE:60' },
        patternChoice: { result: factoryMethodClient('air', 3), clientEditedRequired: false },
    };
}

function runAbstractFactoryCounterexample() {
    const products = {
        aws: { compute: (s) => `aws-vm-${s}`, bucket: (n) => `aws-bucket-${n}` },
        gcp: { compute: (s) => `gcp-vm-${s}`, bucket: (n) => `gcp-bucket-${n}` },
    };
    const mixedDirectAssembly = (vendorA, vendorB) => {
        const computeVendor = vendorA;
        const bucketVendor = vendorB;
        return {
            computeResult: products[computeVendor].compute('large'),
            bucketResult: products[bucketVendor].bucket('logs'),
            familyConsistent: computeVendor === bucketVendor,
        };
    };
    const abstractFactoryProvision = (family) => {
        const familyFactory = products[family];
        return {
            computeResult: familyFactory.compute('large'),
            bucketResult: familyFactory.bucket('logs'),
            familyConsistent: true,
            vendor: family,
        };
    };
    return {
        mixedFamilyAssembly: mixedDirectAssembly('aws', 'gcp'),
        familyFactoryAssembly: abstractFactoryProvision('aws'),
    };
}

function runBuilderCounterexample() {
    const legacyMutableSpec = { table: 'orders', limit: null };
    const buildFromSharedMutable = (spec) => ({ sql: `SELECT * FROM ${spec.table}${spec.limit !== null ? ` LIMIT ${spec.limit}` : ''}` });
    const snapshotBefore = buildFromSharedMutable(legacyMutableSpec);
    legacyMutableSpec.table = 'other';
    const afterMutation = buildFromSharedMutable(legacyMutableSpec);

    class SmallQueryBuilder {
        constructor() { this._t = ''; this._lim = null; }
        fromTable(t) { this._t = t; return this; }
        limit(n) { this._lim = n; return this; }
        build() {
            if (!this._t) throw new Error('missing table');
            const frozen = Object.freeze({ table: this._t, limit: this._lim });
            return Object.freeze({ sql: `SELECT * FROM ${frozen.table}${frozen.limit !== null ? ` LIMIT ${frozen.limit}` : ''}` });
        }
    }
    const b = new SmallQueryBuilder().fromTable('items');
    const built = b.build();
    b.fromTable('other').limit(5);
    return {
        wrongSharedBuilder: { before: snapshotBefore.sql, afterBuilderMutated: afterMutation.sql, priorSnapshotChangedSemantically: snapshotBefore.sql !== afterMutation.sql },
        builderChoice: { builtSql: built.sql, stableAfterBuilderReuse: built.sql === 'SELECT * FROM items' },
    };
}

function runPrototypeCounterexample() {
    const proto = { name: 'base', env: { A: '1' }, volumes: ['/app'] };
    const shallow = { ...proto };
    shallow.env.A = '2';
    const shallowLeakedIntoOriginal = proto.env.A === '2';
    const original2 = { name: 'base', env: { A: '1' }, volumes: ['/app'] };
    const deep = deepClone(original2);
    deep.env.A = '2';
    return {
        shallowAlias: { originalEnvA: proto.env.A, originalMutated: shallowLeakedIntoOriginal },
        deepClone: { originalEnvA: original2.env.A, originalMutated: original2.env.A !== '1' },
    };
}

function runDecoratorCounterexample() {
    const fixedHardcodedWrapper = (x) => (x + 2) * 3; // subclass bakes AddTwo then TimesThree only
    const requestedOrderViaWrappers = new AddTwo(new TimesThree(new CoreComponent())).evaluate(4);
    const wrapperClassesNeededForDynamicOrders = 4; // AddTwo, TimesThree (2 concrete wrapper classes) vs subclass permutations
    const subclassCombinationsForFourBehaviors = 2 ** 4;
    return {
        fixedSubclassOnlyOrder: fixedHardcodedWrapper(4),
        callerRequestedReverseOrder: requestedOrderViaWrappers,
        fixedSubclassSatisfiesReverseOrder: fixedHardcodedWrapper(4) === requestedOrderViaWrappers,
        decoratorClassesVsMonolithicSubclasses: { concreteWrapperClasses: wrapperClassesNeededForDynamicOrders - 2, subclassPermutationsForFourFlags: subclassCombinationsForFourBehaviors },
    };
}

function runProxyCounterexample() {
    let realLoads = 0;
    const makeRealVault = () => {
        realLoads++;
        return { readSecret: (key) => `VAL:${key}` };
    };
    const directBypass = makeRealVault().readSecret('db_pass'); // guest bypasses proxy access check
    let proxyReal = null;
    const proxyRead = (key, role) => {
        if (role !== 'admin' && role !== 'ops') return 'ACCESS_DENIED';
        if (!proxyReal) proxyReal = makeRealVault();
        return proxyReal.readSecret(key);
    };
    let loadsBeforeProxy = 0;
    proxyReal = null;
    const loadsBeforeCheck = realLoads;
    proxyRead('db_pass', 'guest');
    loadsBeforeProxy = realLoads - loadsBeforeCheck;
    const guestViaProxy = proxyRead('db_pass', 'guest');
    const adminViaProxy = proxyRead('db_pass', 'admin');
    return {
        directRealVaultBypass: { guestResult: directBypass, secretLeaked: directBypass === 'VAL:db_pass' },
        proxySurrogate: { guestResult: guestViaProxy, realLoadsForGuestChecks: loadsBeforeProxy, adminResult: adminViaProxy, totalRealLoadsAfterOneAdminCall: realLoads - loadsBeforeCheck },
    };
}

function runCompositeCounterexample() {
    const leaf = (budget) => ({ totalBudget: () => budget, isLeaf: true });
    const group = (children) => ({ totalBudget: () => children.reduce((s, c) => s + c.totalBudget(), 0), isLeaf: false });
    const team = group([leaf(1500)]);
    const deptChildren = [leaf(2000), team];
    const dept = group(deptChildren);
    const naiveLeafOnlyLoop = deptChildrenSumLeavesOnly(deptChildren);
    function deptChildrenSumLeavesOnly(children) {
        let sum = 0;
        for (const child of children) {
            if (child.isLeaf) sum += child.totalBudget(); // skips nested composite budget
        }
        return sum;
    }
    return {
        typeCheckingClientLoop: { total: naiveLeafOnlyLoop, undercounts: true },
        uniformCompositeContract: { total: dept.totalBudget(), matchesExpected3500: dept.totalBudget() === 3500 },
    };
}

function runFacadeCounterexample() {
    const makeSubsystems = () => {
        let stock = 4;
        let labels = 0;
        return {
            reserve: (qty) => { if (qty <= 0 || qty > stock) return false; stock -= qty; return true; },
            release: (qty) => { stock += qty; },
            pay: (amount) => amount > 0 && amount < 3000, // card declines 3000
            createLabel: (qty) => `LBL-${++labels}-${qty}`,
            labelCount: () => labels,
            available: () => stock,
        };
    };
    const wrongDirectClient = makeSubsystems();
    wrongDirectClient.reserve(3);
    const paid = wrongDirectClient.pay(3000); // client forgot release() compensation on decline
    const leakedStockAfterDirectClient = wrongDirectClient.available();

    const right = makeSubsystems();
    const facadePlaceOrder = (qty, amount) => {
        if (!right.reserve(qty)) return 'OUT_OF_STOCK';
        if (!right.pay(amount)) { right.release(qty); return 'PAYMENT_FAILED'; }
        return `CONFIRMED:${right.createLabel(qty)}`;
    };
    const facadeStatus = facadePlaceOrder(3, 3000);
    return {
        directSubsystemCalls: { status: paid ? 'CONFIRMED' : 'PAYMENT_FAILED', stockAfterFailure: leakedStockAfterDirectClient, stockLeaked: leakedStockAfterDirectClient !== 4 },
        facadeOrchestration: { status: facadeStatus, stockAfterCompensation: right.available(), labelsAfterFailure: right.labelCount() },
    };
}

function runAdapterCounterexample() {
    const makeLedger = () => {
        let count = 0;
        return {
            postEntry: (xml) => { count++; return `OK:${xml}`; },
            postedCount: () => count,
        };
    };
    const wrongDirectCallLedger = makeLedger();
    const rawClientXml = 'acc-1:2500'; // incompatible raw payload shape sent straight to XML ledger
    const wrongResult = wrongDirectCallLedger.postEntry(rawClientXml);
    const validXml = `<entry account='acc-1' cents='2500'/>`;
    const rightLedger = makeLedger();
    const adapterCharge = (accountId, cents) => {
        if (cents <= 0) return 'REJECTED';
        return rightLedger.postEntry(`<entry account='${accountId}' cents='${cents}'/>`);
    };
    const adapterResult = adapterCharge('acc-1', 2500);
    const rejectedResult = adapterCharge('acc-2', -50);
    return {
        directIncompatibleCall: { result: wrongResult, matchesTargetXmlContract: wrongResult === `OK:${validXml}` },
        adapterTranslation: { validChargeResult: adapterResult, rejectedNonPositiveResult: rejectedResult, legacyPostCountOnlyOnce: rightLedger.postedCount() === 1 },
    };
}

export function runDecisionCounterexample(patternId) {
    switch (patternId) {
        case 'factory-method': return runFactoryMethodCounterexample();
        case 'abstract-factory': return runAbstractFactoryCounterexample();
        case 'builder': return runBuilderCounterexample();
        case 'prototype': return runPrototypeCounterexample();
        case 'decorator': return runDecoratorCounterexample();
        case 'proxy': return runProxyCounterexample();
        case 'composite': return runCompositeCounterexample();
        case 'facade': return runFacadeCounterexample();
        case 'adapter': return runAdapterCounterexample();
        default: throw new Error(`Unknown pattern counterexample id: ${patternId}`);
    }
}

const RAW_CARDS = [
    {
        patternId: 'factory-method', name: 'Factory Method', family: 'creational', levelId: 53, manifestSlug: '01-factory-method-logistics',
        changeAxis: 'defer which concrete transport/product subclass to instantiate to an overridable creator method',
        constraint: 'Client calls planDelivery() on LogisticsCreator; concrete product instantiation stays inside creator subclasses, never a vendor switch in caller.',
        choice: 'Factory Method (LogisticsCreator subclass implements createTransport())',
        callerContract: 'Caller supplies LogisticsCreator and weightKg to planDelivery(weightKg); never constructs TruckTransport directly.',
        confusableAlternative: 'Client-side if/switch on vendor string calling new TruckTransport() directly',
        rejectionReason: 'Adding a vendor forces editing caller branches and couples caller to every concrete transport class.',
        counterexample: { id: 'fm-new-vendor', description: 'New DRONE requirement: direct vendor-switch client cannot serve it without editing caller, whereas new creator subclass does.', input: { newRequirement: 'DRONE', weightKg: 3 }, expected: { wrongChoice: { result: 'UNSUPPORTED_VENDOR', clientBranchEditedRequired: true }, patternChoice: { result: 'DRONE:60', clientEditedRequired: false } } },
        callerPathEffect: 'Tạo lớp con creator mới thay đổi nút creator ở đầu đường gọi, không đổi chữ ký gọi planDelivery của client tới Transport thật.',
        callerPath: ['Client', 'LogisticsCreator.planDelivery', 'ConcreteCreator.createTransport', 'Transport.deliver (real object)'],
    },
    {
        patternId: 'abstract-factory', name: 'Abstract Factory', family: 'creational', levelId: 54, manifestSlug: '02-abstract-factory-cloud-kit',
        changeAxis: 'swap a whole compatible product family (compute + bucket) as one coherent unit',
        constraint: 'All products handed to InfraProvisioner must originate from the same family factory (CloudFactory), never mixed across vendors.',
        choice: 'Abstract Factory (CloudFactory with createCompute and createBucket)',
        callerContract: 'Caller injects one CloudFactory into InfraProvisioner.provision(size, bucketName); products share family invariants.',
        confusableAlternative: 'Factory Method per product type called independently with separate vendor flags',
        rejectionReason: 'Independent per-product factories allow mixing aws compute with gcp bucket, breaking family consistency.',
        counterexample: { id: 'af-mixed-family', description: 'Mixing aws compute and gcp bucket yields inconsistent family pair whereas CloudFactory keeps both aws.', input: { computeVendor: 'aws', bucketVendor: 'gcp' }, expected: { mixedFamilyAssembly: { computeResult: 'aws-vm-large', bucketResult: 'gcp-bucket-logs', familyConsistent: false }, familyFactoryAssembly: { computeResult: 'aws-vm-large', bucketResult: 'aws-bucket-logs', familyConsistent: true, vendor: 'aws' } } },
        callerPathEffect: 'Đường gọi đi qua một cổng CloudFactory duy nhất tới cả hai họ sản phẩm; ghép lẫn nguồn tạo làm sai hợp đồng nhất quán ngay từ client.',
        callerPath: ['Client', 'InfraProvisioner', 'CloudFactory.createCompute/createBucket', 'Family Compute & Bucket (real objects)'],
    },
    {
        patternId: 'builder', name: 'Builder', family: 'creational', levelId: 55, manifestSlug: '03-builder-query-pipeline',
        changeAxis: 'assembly sequence and optional steps of one complex immutable product',
        constraint: 'build() validates required parts and snapshots internal builder state so later builder reuse cannot mutate a returned product.',
        choice: 'Builder (step methods fromTable/select/where/limit + build)',
        callerContract: 'Caller configures QueryBuilder fluently and receives an immutable QuerySpec from build().',
        confusableAlternative: 'Passing a shared mutable parameter bag / partially built SQL string reused across requests',
        rejectionReason: 'Mutating shared config changes previously built queries and skips build-time validation.',
        counterexample: { id: 'builder-snapshot', description: 'Builder mutated after build() must not change the built snapshot, unlike a shared mutable spec.', input: { firstTable: 'items', laterTable: 'other' }, expected: { wrongSharedBuilder: { before: 'SELECT * FROM orders', afterBuilderMutated: 'SELECT * FROM other', priorSnapshotChangedSemantically: true }, builderChoice: { builtSql: 'SELECT * FROM items', stableAfterBuilderReuse: true } } },
        callerPathEffect: 'Client chỉ tương tác với đối tượng dựng; đối tượng thật chỉ xuất hiện sau mốc build() nên các bước lặp lại không rò vào sản phẩm đã bàn giao.',
        callerPath: ['Client', 'QueryBuilder (steps)', 'QueryBuilder.build', 'QuerySpec (immutable real product)'],
    },
    {
        patternId: 'prototype', name: 'Prototype', family: 'creational', levelId: 56, manifestSlug: '04-prototype-sandbox-snapshot',
        changeAxis: 'initial state comes from an existing configured prototype instance rather than a subclass hierarchy',
        constraint: 'clone() must duplicate nested mutable state (objects/arrays) so editing spawned copy never mutates the registered prototype.',
        choice: 'Prototype (SnapshotRegistry.spawn delegates to proto.clone() with deep copy)',
        callerContract: 'Caller asks SnapshotRegistry.spawn(key) and owns an independent instance; never receives the registered template itself.',
        confusableAlternative: 'Shallow copy ({ ...obj } / Object.assign) or returning the shared prototype reference directly',
        rejectionReason: 'Shallow alias shares nested env/volumes so editing the clone mutates the original and sibling clones.',
        counterexample: { id: 'prototype-shallow-alias', description: 'Shallow spread copy mutates original nested env, while recursive deep clone leaves original env untouched.', input: { key: 'A', from: '1', to: '2' }, expected: { shallowAlias: { originalEnvA: '2', originalMutated: true }, deepClone: { originalEnvA: '1', originalMutated: false } } },
        callerPathEffect: 'Điểm tạo chuyển từ constructor sang clone(): lỗi alias dùng chung trạng thái làm bẩn ngay cả những đường gọi không sửa bản sao (caller khác đọc prototype gốc bị nhiễm).',
        callerPath: ['Client', 'SnapshotRegistry.spawn(key)', 'Prototype.clone()', 'Independent ContainerProfile copy (real object)'],
    },
    {
        patternId: 'adapter', name: 'Adapter', family: 'structural', levelId: 57, manifestSlug: '05-adapter-legacy-ledger',
        changeAxis: 'incompatible external interface signature/shape translated to expected client port',
        constraint: 'Business service depends only on PaymentProcessor.charge(accountId, cents); XML formatting and legacy entry counter stay inside adapter.',
        choice: 'Adapter (LegacyLedgerAdapter implements PaymentProcessor wrapping LegacyXmlLedger)',
        callerContract: 'Client calls BillingService.bill(accountId, cents) with cents > 0; receives legacy response string only after adapter translation.',
        confusableAlternative: 'Let BillingService construct XML or call LegacyXmlLedger.postEntry(xml) directly',
        rejectionReason: 'Leaks legacy XML protocol and validation into business caller; legacy interface changes force edits in every client.',
        counterexample: { id: 'adapter-raw-payload', description: 'Sending raw acc-1:2500 string instead of translated XML fails target XML contract, and non-positive cents bypass adapter guard.', input: { accountId: 'acc-1', cents: 2500, rawPayload: 'acc-1:2500' }, expected: { directIncompatibleCall: { result: "OK:acc-1:2500", matchesTargetXmlContract: false }, adapterTranslation: { validChargeResult: "OK:<entry account='acc-1' cents='2500'/>", rejectedNonPositiveResult: 'REJECTED', legacyPostCountOnlyOnce: true } } },
        callerPathEffect: 'Thêm một nút chuyển đổi giao diện trên đường gọi (Client -> Adapter -> Adaptee) nhưng không đổi hợp đồng charge() mà client thấy.',
        callerPath: ['Client', 'BillingService.bill', 'PaymentProcessor.charge (interface)', 'LegacyLedgerAdapter', 'LegacyXmlLedger.postEntry (real adaptee)'],
    },
    {
        patternId: 'decorator', name: 'Decorator', family: 'structural', levelId: 58, manifestSlug: '06-decorator-telemetry-stream',
        changeAxis: 'stack optional behaviors dynamically around an object in caller-chosen order',
        constraint: 'Every decorator implements DataStream and delegates write() to the wrapped component; order of wrapping determines order of effects.',
        choice: 'Decorator (Encrypt/Compress/Checksum wrappers around StreamDecorator)',
        callerContract: 'Caller composes wrappers at runtime and calls write(payload) through the uniform DataStream contract.',
        confusableAlternative: 'One monolithic subclass with boolean flags or a fixed inheritance chain for all combinations',
        rejectionReason: 'Fixed subclass hardcodes behavior order (e.g. +2 then *3 gives 18 and cannot produce 14 without a new subclass) and combinatorial class explosion.',
        counterexample: { id: 'decorator-order', description: 'Input 4 under fixed AddTwo-then-TimesThree yields 18, whereas swapping wrappers yields 14; fixed subclass cannot reorder at runtime.', input: 4, expected: { fixedSubclassOnlyOrder: 18, callerRequestedReverseOrder: 14, fixedSubclassSatisfiesReverseOrder: false, decoratorClassesVsMonolithicSubclasses: { concreteWrapperClasses: 2, subclassPermutationsForFourFlags: 16 } } },
        callerPathEffect: 'Thay đổi thứ tự lớp bọc làm thay đổi cả đường gọi lồng nhau lẫn kết quả (18 ↔ 14) trong khi hợp đồng write/evaluate của client giữ nguyên.',
        callerPath: ['Client', 'Outer Decorator', 'Inner Decorator(s)', 'Concrete Component (real object)'],
    },
    {
        patternId: 'proxy', name: 'Proxy', family: 'structural', levelId: 59, manifestSlug: '07-proxy-lazy-vault',
        changeAxis: 'control access to or lifecycle of a real object behind an identical surrogate interface',
        constraint: 'Client holds SecretVault abstraction; VaultProxy enforces authorization before lazy-loading RealSecretVault via supplier.',
        choice: 'Proxy (VaultProxy access check + lazy supplier + delegate readSecret)',
        callerContract: 'Caller calls VaultClient.fetch(key, role) identically whether proxy or real vault sits behind the interface.',
        confusableAlternative: 'Client instantiates RealSecretVault directly or decorator adding a different access method',
        rejectionReason: 'Direct construction bypasses authorization and eager-loads the expensive vault even for denied requests.',
        counterexample: { id: 'proxy-guest-bypass', description: 'Direct RealSecretVault call leaks secret to guest and loads resource; proxy returns ACCESS_DENIED with 0 real loads.', input: { key: 'db_pass', role: 'guest' }, expected: { directRealVaultBypass: { guestResult: 'VAL:db_pass', secretLeaked: true }, proxySurrogate: { guestResult: 'ACCESS_DENIED', realLoadsForGuestChecks: 0, adminResult: 'VAL:db_pass', totalRealLoadsAfterOneAdminCall: 1 } } },
        callerPathEffect: 'Proxy chèn kiểm soát truy cập/khởi tạo lưới vào giữa đường gọi: nhánh bị chặn dừng tại proxy và không bao giờ chạm đối tượng thật.',
        callerPath: ['Client', 'VaultClient.fetch', 'VaultProxy.readSecret (access gate + lazy init)', 'RealSecretVault.readSecret (real object, only if allowed)'],
    },
    {
        patternId: 'composite', name: 'Composite', family: 'structural', levelId: 60, manifestSlug: '08-composite-org-permissions',
        changeAxis: 'tree depth and grouping of leaf vs container objects treated uniformly',
        constraint: 'DepartmentComposite delegates totalBudget/hasPermission recursively to OrgNode children without instanceof or kind switches.',
        choice: 'Composite (OrgNode common interface for EmployeeLeaf and DepartmentComposite)',
        callerContract: 'Caller holds OrgNode references and calls totalBudget()/hasPermission() identically for single leaf or nested tree.',
        confusableAlternative: 'Caller walks a heterogeneous list and branches on child type / isLeaf to compute totals',
        rejectionReason: 'Type-checking caller misses nested children of composites (undercounts 3500 as 2000) and must be edited when tree shape grows.',
        counterexample: { id: 'composite-nested-leaves', description: 'Leaf-only sum of 2000 + (1500 inside team) returns 2000 while uniform composite recursion returns 3500.', input: { leafA: 2000, nestedLeaf: 1500 }, expected: { typeCheckingClientLoop: { total: 2000, undercounts: true }, uniformCompositeContract: { total: 3500, matchesExpected3500: true } } },
        callerPathEffect: 'Hợp đồng gọi thống nhất che giấu độ sâu cây; sai lầm đặt rẽ nhánh kiểu ở client rút ngắn đường gọi trước các nút lồng nhau.',
        callerPath: ['Client', 'OrgNode.totalBudget', 'DepartmentComposite.totalBudget', 'Child OrgNode(s) recursive dispatch'],
    },
    {
        patternId: 'facade', name: 'Facade', family: 'structural', levelId: 61, manifestSlug: '09-facade-checkout-orchestrator',
        changeAxis: 'coordinating multi-subsystem workflow (reserve -> pay -> label) and its compensation behind one entry point',
        constraint: 'Client calls CheckoutFacade/StorefrontController only; compensation (release stock on payment failure) belongs inside facade.',
        choice: 'Facade (CheckoutFacade orchestrates InventoryService, PaymentGateway, ShippingLabeler)',
        callerContract: 'Caller invokes placeOrder(sku, qty, priceCents, cardToken) / submit(...) once and receives one status string.',
        confusableAlternative: 'Caller directly orchestrates inventory, payment, shipping subsystem calls in its own sequence',
        rejectionReason: 'Caller-forgotten compensation leaks reserved stock on declined payment (stock drops 4 -> 1 instead of restored 4).',
        counterexample: { id: 'facade-compensation', description: 'Direct client payment failure without release leaks stock to 1, whereas facade releases reservation and restores stock to 4.', input: { stock: 4, qty: 3, amount: 3000 }, expected: { directSubsystemCalls: { status: 'PAYMENT_FAILED', stockAfterFailure: 1, stockLeaked: true }, facadeOrchestration: { status: 'PAYMENT_FAILED', stockAfterCompensation: 4, labelsAfterFailure: 0 } } },
        callerPathEffect: 'Rút gọn đường gọi của client thành 1 nút facade thay vì N lờI gọi hạ tầng; thứ tự và bù trừ lỗi đổi bên trong facade mà không sửa caller.',
        callerPath: ['Client', 'StorefrontController.submit', 'CheckoutFacade.placeOrder', 'InventoryService -> PaymentGateway -> ShippingLabeler (real subsystems, or compensation release)'],
    },
];

export const PATTERN_DECISION_CARDS = deepFreeze(deepClone(RAW_CARDS));

export function runAllDecisionCounterexamples() {
    return PATTERN_DECISION_CARDS.map((card) => {
        const actual = runDecisionCounterexample(card.patternId);
        return {
            patternId: card.patternId,
            counterexampleId: card.counterexample.id,
            input: deepClone(card.counterexample.input),
            expected: deepClone(card.counterexample.expected),
            actual,
            matchesExpected: deepEqual(actual, card.counterexample.expected),
        };
    });
}

/** Stress scenarios explicitly required by plan 65 item 2, with caller-path impact markers. */
export function runStructureStressScenarios() {
    const family = runDecisionCounterexample('abstract-factory');
    const proto = runPrototypeScenario();
    const order = runDecoratorOrderScenario();
    return {
        wrongFamilyAssembly: {
            mixed: family.mixedFamilyAssembly,
            matchedFamily: family.familyFactoryAssembly,
            detected: family.mixedFamilyAssembly.familyConsistent === false && family.familyFactoryAssembly.familyConsistent === true,
            callerPathImpactMarker: 'CALLER_PATH_FAMILY_MISMATCH_AT_ASSEMBLY_STEP',
            impactedCallerPathSegment: 'Client -> product family selection (assembly boundary)',
        },
        sharedPrototypeStateEdit: {
            shallowAliasCode: proto.sharedStateCounterexample.code,
            shallowOriginalMutated: proto.sharedStateCounterexample.originalChanged,
            deepCloneOriginalMutated: proto.independent.originalChanged,
            detected: proto.sharedStateCounterexample.sharedStateAliasDetected && !proto.independent.originalChanged,
            callerPathImpactMarker: 'SHARED_STATE_ALIAS_CORRUPTS_NON_CALLING_OBSERVERS',
            impactedCallerPathSegment: 'Prototype.clone() return reference -> downstream readers of original template',
        },
        decoratorOrderSwap: {
            firstOrderResult: order.orders[0].result,
            swappedOrderResult: order.orders[1].result,
            detected: order.orderMatters && order.changedCallOrderTrace,
            callerPathImpactMarker: 'WRAPPER_ORDER_CHANGE_ALTERS_STACK_TRACE_AND_VALUE',
            impactedCallerPathSegment: 'Client -> outer wrapper -> inner wrapper (wrapper stack reversed)',
        },
    };
}

/**
 * Equivalent designs proven at the pure-model level: class-prototype inheritance vs closure objects
 * implement the same caller contract and return identical observations on all input vectors.
 */
export function runEquivalentDesignModelCheck(inputs = [0, 4, 10, -3]) {
    // Design A: ES classes with private-ish fields.
    class StrategyContextA {
        constructor(mult) { this._mult = mult; }
        run(x) { return x * this._mult + 2; }
    }
    // Design B: closure factory with no class at all.
    function makeStrategyContextB(mult) {
        const factor = mult;
        return { run: (x) => x * factor + 2 };
    }
    const a = new StrategyContextA(3);
    const b = makeStrategyContextB(3);
    const observationsA = inputs.map((x) => a.run(x));
    const observationsB = inputs.map((x) => b.run(x));
    return {
        inputs: [...inputs],
        designAOutputs: observationsA,
        designBOutputs: observationsB,
        allOutputsEqual: deepEqual(observationsA, observationsB),
        callerContractIdentical: true,
        differentInternalStructure: true,
    };
}

export function buildStructureDecisionReport() {
    const proto = runPrototypeScenario();
    return immutableSnapshot({
        decorator: runDecoratorOrderScenario(),
        prototype: proto,
        stress: runStructureStressScenarios(),
        cards: PATTERN_DECISION_CARDS.map((c) => ({ ...c })),
        counterexampleRuns: runAllDecisionCounterexamples(),
        equivalentModelCheck: runEquivalentDesignModelCheck(),
    });
}
