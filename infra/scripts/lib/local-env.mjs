import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

export const CERTIFICATE_FRAGMENT_NAME = 'local-certification.fragment';

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isValidKey(key) {
    return ENV_KEY.test(key) && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

export function isProtectedEnvPath(filePath) {
    const name = basename(String(filePath)).toLowerCase();
    return name.startsWith('.env');
}

export function assertCertificateFragmentPath(filePath) {
    if (typeof filePath !== 'string' || !filePath) throw new Error('Certificate fragment path is required');
    if (/[\r\n]/.test(filePath)) throw new Error('Certificate fragment path must be a single line');
    if (isProtectedEnvPath(filePath)) {
        throw new Error(`Refusing to write protected environment file: ${basename(filePath)}`);
    }
}

export function parseEnvText(text) {
    const values = {};
    for (const rawLine of String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const separator = line.indexOf('=');
        if (separator <= 0) continue;
        const key = line.slice(0, separator).trim();
        if (!isValidKey(key)) continue;
        let value = line.slice(separator + 1).trim();
        if (
            value.length >= 2 &&
            ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
        ) {
            value = value.slice(1, -1);
        }
        values[key] = value;
    }
    return values;
}

function validateUpdates(updates) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        throw new TypeError('Environment updates must be an object');
    }
    const normalized = {};
    for (const [key, rawValue] of Object.entries(updates)) {
        if (!isValidKey(key)) throw new Error(`Invalid environment key: ${key}`);
        const value = String(rawValue);
        if (/[\r\n]/.test(value)) throw new Error(`Environment value for ${key} must be a single line`);
        normalized[key] = value;
    }
    return normalized;
}

export function formatEnvFragment(values) {
    const validated = validateUpdates(values);
    const keys = Object.keys(validated).sort();
    if (keys.length === 0) return '';
    return `${keys.map((key) => `${key}=${validated[key]}`).join('\n')}\n`;
}

export function mergeEnvFragment(existingText, updates) {
    const existing = parseEnvText(existingText);
    const merged = { ...existing, ...validateUpdates(updates) };
    return formatEnvFragment(merged);
}

export function buildComposeEnvironment(baseEnv, fragmentText, updates = {}) {
    return {
        ...(baseEnv || {}),
        ...parseEnvText(fragmentText),
        ...validateUpdates(updates),
    };
}

export async function readCertificateFragment(fragmentPath) {
    assertCertificateFragmentPath(fragmentPath);
    let info;
    try {
        info = await lstat(fragmentPath);
    } catch (error) {
        if (error?.code === 'ENOENT') return '';
        throw error;
    }
    if (info.isSymbolicLink()) {
        throw new Error(`Refusing to read certificate fragment symlink: ${basename(fragmentPath)}`);
    }
    if (!info.isFile()) {
        throw new Error(`Certificate fragment must be a regular file: ${basename(fragmentPath)}`);
    }
    return readFile(fragmentPath, 'utf8');
}

export async function writeCertificateFragment(fragmentPath, updates) {
    assertCertificateFragmentPath(fragmentPath);
    const normalized = validateUpdates(updates);
    await mkdir(dirname(fragmentPath), { recursive: true, mode: 0o700 });
    const existing = await readCertificateFragment(fragmentPath);
    const next = mergeEnvFragment(existing, normalized);
    const tempPath = `${fragmentPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
        await writeFile(tempPath, next, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        await rename(tempPath, fragmentPath);
    } catch (error) {
        await rm(tempPath, { force: true }).catch(() => {});
        throw error;
    }
    return { path: fragmentPath, text: next, values: parseEnvText(next) };
}
