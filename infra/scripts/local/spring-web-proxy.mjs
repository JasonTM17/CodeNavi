import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { practiceCases } from './spring-web-browser.mjs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const types = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.mjs', 'text/javascript; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.svg', 'image/svg+xml'],
    ['.woff2', 'font/woff2'],
    ['.png', 'image/png'],
    ['.ico', 'image/x-icon'],
]);

function springOrigin(raw) {
    const url = new URL(raw);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
        url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
        throw new Error('Expected a dedicated loopback Spring origin');
    }
    return url.origin;
}

function forward(req, res, target) {
    const headers = {};
    for (const key of ['cookie', 'content-type', 'content-length', 'x-codenavi-csrf', 'x-codenavi-client']) {
        if (req.headers[key] !== undefined) headers[key] = req.headers[key];
    }
    const upstream = httpRequest(target, { method: req.method, headers }, (reply) => {
        const returned = {};
        for (const key of ['content-type', 'set-cookie', 'x-request-id']) {
            if (reply.headers[key] !== undefined) returned[key] = reply.headers[key];
        }
        res.writeHead(reply.statusCode ?? 502, { ...returned, 'cache-control': 'no-store' });
        reply.on('error', () => res.destroy());
        reply.pipe(res);
    });
    upstream.setTimeout(30_000, () => upstream.destroy());
    upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502).end();
        else res.destroy();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
}

export async function startSpringWebProxy({ spring, webRoot }) {
    const origin = springOrigin(spring);
    const root = await realpath(webRoot);
    const server = createServer((req, res) => {
        void (async () => {
            res.setHeader('x-content-type-options', 'nosniff');
            const path = new URL(req.url, 'http://127.0.0.1');
            if (req.method === 'GET' && path.pathname === '/codenavi/local-editor.json') {
                const items = await Promise.all(practiceCases.map(async ([id, mode, runtimeId, file]) => {
                    const source = new URL('../../../content/problems/' + file, import.meta.url);
                    const manifest = JSON.parse(await readFile(source, 'utf8'));
                    if (manifest.mode !== mode) throw new Error('Seed mismatch');
                    // Only public editor fields cross into the browser.
                    const { statement, constraints, difficulty, tags, limits, starterCode } = manifest;
                    const runtimes = mode === 'sql_query' ? ['postgresql', 'mysql'] : [runtimeId];
                    const item = { id, mode, runtimeId, statement, constraints, difficulty, tags, limits, runtimes,
                        starterCode: Object.fromEntries(runtimes.map(key => [key, starterCode?.[key] ?? ''])) };
                    if (mode === 'sql_query') item.sqlSchema = manifest.sql.publicSchema;
                    if (mode === 'system_design') {
                        const { version, world, worldTitle, scenarioBrief, sla, allowedComponents,
                            publicWaves, starterTopology } = manifest.systemDesign;
                        item.systemDesign = { version, world, worldTitle, scenarioBrief, sla,
                            allowedComponents, publicWaves, starterTopology };
                    }
                    return item;
                }));
                res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
                return res.end(JSON.stringify(items));
            }
            if (path.pathname.startsWith('/codenavi/api/v1/')) {
                // Pin the upstream and exclude all internal worker routes.
                return forward(req, res, origin + path.pathname + path.search);
            }
            if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
            if (/^\/codenavi(?:\/(?:index\.html|account|history|game(?:\/level\/\d+)?|leaderboard|author|contests(?:\/[a-f0-9-]{36})?|problems\/\d+)?)?$/.test(path.pathname)) {
                const html = await readFile(resolve(root, 'index.html'), 'utf8');
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
                return res.end(html.replace('<head>', '<head><meta name="cn-local-spring" content="1">')
                    .replace('<footer class="cn-footer">', '<footer class="cn-footer"><span>Spring local · Môi trường luyện tập riêng</span>'));
            }
            if (!path.pathname.startsWith('/codenavi/')) return res.writeHead(404).end();
            const leaf = path.pathname === '/codenavi/assets/antd-ui.js'
                ? 'dist/antd-ui.js' : decodeURIComponent(path.pathname.slice('/codenavi/'.length));
            if (leaf.includes('\\') || leaf.split('/').some((part) => !part || part.startsWith('.'))) {
                return res.writeHead(404).end();
            }
            const file = resolve(root, leaf);
            const type = types.get(extname(file));
            if (!file.startsWith(root + sep) || !type || await realpath(file) !== file) {
                return res.writeHead(404).end();
            }
            const info = await stat(file);
            if (!info.isFile()) return res.writeHead(404).end();
            res.writeHead(200, { 'content-type': type, 'content-length': info.size, 'cache-control': 'no-store' });
            if (req.method === 'HEAD') return res.end();
            await pipeline(createReadStream(file), res);
        })().catch(() => {
            if (!res.headersSent) res.writeHead(404).end();
            else res.destroy();
        });
    });
    await new Promise((done, fail) => {
        server.once('error', fail);
        server.listen(0, '127.0.0.1', done);
    });
    return {
        url: 'http://127.0.0.1:' + server.address().port,
        close: () => new Promise((done, fail) => server.close((err) => err ? fail(err) : done())),
    };
}

if (import.meta.main) {
    const webRoot = fileURLToPath(new URL('../../../apps/web/', import.meta.url));
    await stat(resolve(webRoot, 'dist/antd-ui.js'));
    const proxy = await startSpringWebProxy({ spring: process.env.CODENAVI_SPRING_URL, webRoot });
    console.log(proxy.url + '/codenavi');
    process.once('SIGINT', () => void proxy.close());
}
