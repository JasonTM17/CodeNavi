package patterns

const jsAssertEqHelper = `
    const __cn_is = Object.is;
    const __cn_create = Object.create;
    const __cn_keys = Object.keys;
    const __cn_hasOwn = Object.hasOwn;
    const __cn_isArray = Array.isArray;
    const __cn_isNaN = Number.isNaN;
    const __cn_WeakMap = WeakMap;
    const __cn_wmHas = WeakMap.prototype.has;
    const __cn_wmGet = WeakMap.prototype.get;
    const __cn_wmSet = WeakMap.prototype.set;
    const __cn_wmDelete = WeakMap.prototype.delete;

    function __cn_deepEq(a, b, seen) {
        if (__cn_is(a, b)) return true;
        if (typeof a === 'number' && typeof b === 'number') {
            return a === b || (__cn_isNaN(a) && __cn_isNaN(b));
        }
        if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
        const aArr = __cn_isArray(a);
        if (aArr !== __cn_isArray(b)) return false;
        if (__cn_wmHas.call(seen, a)) return __cn_wmGet.call(seen, a) === b;
        __cn_wmSet.call(seen, a, b);
        try {
            if (aArr) {
                if (a.length !== b.length) return false;
                for (let i = 0; i < a.length; i++) {
                    if (__cn_hasOwn(a, i) !== __cn_hasOwn(b, i)) return false;
                    if (__cn_hasOwn(a, i) && !__cn_deepEq(a[i], b[i], seen)) return false;
                }
                return true;
            }
            const aKeys = __cn_keys(a);
            const bKeys = __cn_keys(b);
            if (aKeys.length !== bKeys.length) return false;
            for (let i = 0; i < aKeys.length; i++) {
                const key = aKeys[i];
                if (!__cn_hasOwn(b, key) || !__cn_deepEq(a[key], b[key], seen)) return false;
            }
            return true;
        } finally {
            __cn_wmDelete.call(seen, a);
        }
    }
`
