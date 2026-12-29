/**
 * Shared Playwright module and browser executable discovery for E2E suites.
 * Each suite keeps its browser choice, viewport, skip conditions, assertions
 * and artifact location.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

export class BrowserSetupError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = 'BrowserSetupError';
        this.code = 'BROWSER_SETUP_NOT_RUN';
    }
}

export async function resolvePlaywright({
    env = process.env,
    importImpl = (candidate) => import(candidate),
    requireResolve = (pkg) => require.resolve(pkg),
} = {}) {
    const candidates = [];
    if (env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(env.CODENAVI_PLAYWRIGHT_MODULE);
    for (const pkg of ['playwright', 'playwright-core']) {
        candidates.push(pkg);
        try {
            candidates.push(pathToFileURL(requireResolve(pkg)).href);
        } catch {}
    }
    for (const candidate of [...new Set(candidates)]) {
        try {
            const mod = await importImpl(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new BrowserSetupError('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE or install playwright-core.');
}

export function detectBrowserExecutable({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
    if (env.CODENAVI_CHROMIUM) return env.CODENAVI_CHROMIUM;
    if (env.CODENAVI_CHROME_PATH) return env.CODENAVI_CHROME_PATH;
    const candidates = [];
    if (platform === 'win32') {
        const pf = env.PROGRAMFILES || 'C:\\Program Files';
        const pf86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        const local = env.LOCALAPPDATA || '';
        candidates.push(
            join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        );
    } else if (platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        );
    } else {
        candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge');
    }
    return candidates.find((candidate) => candidate && exists(candidate));
}

export async function launchBrowser(
    chromium,
    { executablePath = detectBrowserExecutable(), headless = true, args = ['--no-sandbox'] } = {},
) {
    try {
        return await chromium.launch({
            ...(executablePath ? { executablePath } : {}),
            headless,
            args,
        });
    } catch (error) {
        throw new BrowserSetupError(`Browser launch failed (NOT_RUN): ${error?.message ?? String(error)}`, { cause: error });
    }
}
