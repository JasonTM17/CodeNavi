import { test } from 'node:test';
import assert from 'node:assert/strict';

function makeElement(tag) {
    const node = {
        tagName: String(tag).toUpperCase(),
        attributes: new Map(),
        children: [],
        className: '',
        hidden: false,
        textContent: '',
        value: '',
        disabled: false,
        classList: {
            add: (...cls) => {
                const set = new Set(node.className.split(/\s+/).filter(Boolean));
                for (const c of cls) set.add(c);
                node.className = [...set].join(' ');
            },
            toggle: (cls, force) => {
                const set = new Set(node.className.split(/\s+/).filter(Boolean));
                const next = force === undefined ? !set.has(cls) : Boolean(force);
                if (next) set.add(cls);
                else set.delete(cls);
                node.className = [...set].join(' ');
            },
        },
        setAttribute(k, v) {
            this.attributes.set(k, String(v));
            if (k === 'class') this.className = String(v);
            if (k === 'hidden') this.hidden = true;
        },
        getAttribute(k) {
            return this.attributes.has(k) ? this.attributes.get(k) : null;
        },
        removeAttribute(k) {
            this.attributes.delete(k);
            if (k === 'hidden') this.hidden = false;
        },
        addEventListener() {},
        removeEventListener() {},
        focus() {},
        append(...items) {
            this.children.push(...items.flat().filter(Boolean));
        },
        replaceChildren(...items) {
            this.children = items.flat().filter(Boolean);
        },
    };
    return node;
}

function collectNodes(root, predicate, out = []) {
    if (!root || typeof root !== 'object') return out;
    if (predicate(root)) out.push(root);
    for (const child of root.children || []) collectNodes(child, predicate, out);
    return out;
}

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/account',
        href: 'http://127.0.0.1:8080/codenavi/account',
        origin: 'http://127.0.0.1:8080',
        search: '',
    };
}
if (!globalThis.history) {
    globalThis.history = { replaceState() {} };
}
if (!globalThis.document) {
    globalThis.document = {
        documentElement: { lang: 'vi' },
        createElement: makeElement,
        createElementNS: (_ns, tag) => makeElement(tag),
        createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
        querySelector: () => null,
    };
}

const { resolveOidcProviders, renderAuthView } = await import('../../apps/web/src/features/auth/auth-view.mjs');

test('resolveOidcProviders() drops empty, disabled, missing-startUrl, and unsafe providers', () => {
    assert.deepEqual(resolveOidcProviders(null, '/codenavi'), []);
    assert.deepEqual(resolveOidcProviders({}, '/codenavi'), []);
    assert.deepEqual(resolveOidcProviders({ providers: [] }, '/codenavi'), []);
    assert.deepEqual(
        resolveOidcProviders(
            {
                providers: [
                    // Legacy bare shape without enabled/startUrl must NOT synthesize dead /start hrefs.
                    { key: 'google', displayName: 'Google' },
                    { key: 'github', displayName: 'GitHub', enabled: false, startUrl: '/codenavi/api/v1/auth/oidc/github/start' },
                    { key: 'missing-url', displayName: 'Missing URL', enabled: true },
                    { key: 'external', displayName: 'External', enabled: true, startUrl: 'https://evil.example/start' },
                    { key: 'proto-rel', displayName: 'ProtoRel', enabled: true, startUrl: '//evil.example/start' },
                    { key: 'traversal', displayName: 'Traversal', enabled: true, startUrl: '/codenavi/../evil' },
                    { key: 'bad key!', displayName: 'BadKey', enabled: true, startUrl: '/codenavi/api/v1/auth/oidc/bad/start' },
                    { key: 'other-base', displayName: 'OtherBase', enabled: true, startUrl: '/other/api/v1/auth/oidc/x/start' },
                ],
            },
            '/codenavi',
        ),
        [],
    );

    assert.deepEqual(
        resolveOidcProviders(
            {
                providers: [
                    {
                        key: 'okta',
                        displayName: 'Okta SSO',
                        enabled: true,
                        startUrl: '/codenavi/api/v1/auth/oidc/okta/start',
                    },
                ],
            },
            '/codenavi',
        ),
        [
            {
                key: 'okta',
                displayName: 'Okta SSO',
                startUrl: '/codenavi/api/v1/auth/oidc/okta/start',
            },
        ],
    );
});

test('renderAuthView() renders zero OIDC /start links when discovery is empty or unconfigured', async (t) => {
    const origFetch = globalThis.fetch;
    let oidcPayload = { providers: [] };
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/api/v1/auth/session')) {
            return new Response(JSON.stringify({ domainId: 'default', user: null, csrfToken: 'c' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        if (u.endsWith('/api/v1/auth/oidc/providers')) {
            return new Response(JSON.stringify(oidcPayload), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        throw new Error(`Unexpected fetch: ${u}`);
    };
    t.after(() => {
        globalThis.fetch = origFetch;
    });

    const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

    // Case 1: empty providers list
    const main1 = makeElement('main');
    const view1 = renderAuthView(main1);
    await flush();
    const links1 = collectNodes(main1, (n) => n.tagName === 'A' && String(n.attributes.get('href') || '').includes('/auth/oidc/'));
    assert.equal(links1.length, 0);
    const sec1 = collectNodes(main1, (n) => n.className.includes('cn-oidc-providers'));
    assert.equal(sec1.length, 1);
    assert.equal(sec1[0].hidden, true);
    view1.dispose();

    // Case 2: bare unconfigured entries without enabled=true + startUrl
    oidcPayload = { providers: [{ key: 'mock', displayName: 'Mock SSO' }] };
    const main2 = makeElement('main');
    const view2 = renderAuthView(main2);
    await flush();
    const links2 = collectNodes(main2, (n) => n.tagName === 'A' && String(n.attributes.get('href') || '').includes('/auth/oidc/'));
    assert.equal(links2.length, 0);
    const sec2 = collectNodes(main2, (n) => n.className.includes('cn-oidc-providers'));
    assert.equal(sec2[0].hidden, true);
    view2.dispose();

    // Case 3: explicitly enabled provider with valid same-origin startUrl
    oidcPayload = {
        providers: [
            {
                key: 'okta',
                displayName: 'Okta SSO',
                enabled: true,
                startUrl: '/codenavi/api/v1/auth/oidc/okta/start',
            },
        ],
    };
    const main3 = makeElement('main');
    const view3 = renderAuthView(main3);
    await flush();
    const links3 = collectNodes(main3, (n) => n.tagName === 'A' && String(n.attributes.get('href') || '').includes('/auth/oidc/'));
    assert.equal(links3.length, 1);
    assert.equal(links3[0].attributes.get('href'), '/codenavi/api/v1/auth/oidc/okta/start');
    assert.equal(links3[0].textContent, 'Okta SSO');
    const sec3 = collectNodes(main3, (n) => n.className.includes('cn-oidc-providers'));
    assert.equal(sec3[0].hidden, false);
    view3.dispose();
});
