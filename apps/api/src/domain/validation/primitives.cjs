'use strict';
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const {
  CONTRACT_VERSION, EXECUTION_MODES, ALGORITHM_MODES: CONTRACT_ALGORITHM_MODES, RUNTIMES, VERDICTS,
  canonicalJson, sha256, sanitizeSystemDesignPreview, sanitizeDesignPatternPreview,
} = require('../../../../../packages/contracts/index.cjs');

class CodeNaviError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new CodeNaviError(code, status); };
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [null, Object.prototype].includes(Object.getPrototypeOf(v));
const list = (v) => Array.isArray(v) ? v : Object.values(v || {});
const MODES = list(EXECUTION_MODES);
const RUNTIME_IDS = list(RUNTIMES);
const VERDICT_IDS = list(VERDICTS);
const { validateAlgorithmSpec } = require('../../../../../packages/judge-algorithm/src/contract.ts');
const { validateCustomInput, sanitizeCustomRunOutput } = require('../../../../../packages/judge-algorithm/src/custom-run.ts');
const ALGORITHM_MODES = list(CONTRACT_ALGORITHM_MODES);
const EXECUTION_FAILURES = ['CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'];
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SOURCE_BYTES = 256 * 1024;
const ACTIVE = ['queued', 'preparing', 'compiling', 'running', 'checking'];
const TERMINAL = ['finished', 'canceled'];
function string(value, name, max = 256) {
  if (typeof value !== 'string' || !value.length || Buffer.byteLength(value) > max) fail(`INVALID_${name}`);
  return value;
}
function boundedJson(value, max = MAX_MANIFEST_BYTES) {
  let text;
  try { text = canonicalJson(value); } catch { fail('INVALID_JSON'); }
  if (Buffer.byteLength(text) > max) fail('PAYLOAD_TOO_LARGE', 413);
  return text;
}
function digest(value) { return sha256(boundedJson(value)); }
function isCustomRun(context) {
  return plain(context) && context.purpose === 'run' && context.runKind === 'custom'
    && ALGORITHM_MODES.includes(context.mode);
}
function normalizeCustomInput(spec, input) {
  try {
    // Validate both framing and typed values, then detach the durable snapshot
    // from caller-owned objects without changing signed zero.
    return JSON.parse(boundedJson(validateCustomInput(spec, input), 65536));
  } catch { fail('INVALID_CUSTOM_INPUT', 400); }
}
function tokenHash(token) { return createHash('sha256').update(string(token, 'LEASE_TOKEN', 256)).digest('hex'); }
function newLease() { return randomBytes(32).toString('hex'); }
function literalSearchPattern(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const REVISION_CURSOR_MAX_BYTES = 1024;
const REVISION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
/** A position token, never an authorization token or a caller-provided query. */
function revisionPageCursor(domainId, problemId, revision) {
  if (!(revision.createdAt instanceof Date) || !Number.isFinite(+revision.createdAt)
      || typeof revision._id !== 'string' || !REVISION_ID_PATTERN.test(revision._id)) fail('INVALID_REVISION_METADATA', 500);
  const token = Buffer.from(canonicalJson({ v: 1, domainId, problemId,
    createdAt: revision.createdAt.toISOString(), revisionId: revision._id }), 'utf8').toString('base64url');
  if (token.length > REVISION_CURSOR_MAX_BYTES) fail('INVALID_REVISION_METADATA', 500);
  return token;
}
function parseRevisionPage(domainId, problemId, options = {}) {
  if (!plain(options)) fail('INVALID_REVISION_PAGE');
  const rawSize = options.pageSize === undefined ? 20 : options.pageSize;
  if (!(typeof rawSize === 'number' || typeof rawSize === 'string' && /^[1-9][0-9]{0,2}$/.test(rawSize))) {
    fail('INVALID_PAGE_SIZE');
  }
  const pageSize = Number(rawSize);
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) fail('INVALID_PAGE_SIZE');
  if (options.cursor === undefined) return { pageSize, before: null };
  const token = options.cursor;
  if (typeof token !== 'string' || !token.length || token.length > REVISION_CURSOR_MAX_BYTES
      || !/^[A-Za-z0-9_-]+$/.test(token)) fail('INVALID_REVISION_CURSOR');
  let value;
  try {
    const bytes = Buffer.from(token, 'base64url');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(text);
    // Reject malformed encoding, duplicate keys and alternate JSON representations.
    if (Buffer.from(canonicalJson(value), 'utf8').toString('base64url') !== token) fail('INVALID_REVISION_CURSOR');
  } catch { fail('INVALID_REVISION_CURSOR'); }
  if (!plain(value) || Object.keys(value).length !== 5 || value.v !== 1
      || value.domainId !== domainId || value.problemId !== problemId
      || typeof value.revisionId !== 'string' || !REVISION_ID_PATTERN.test(value.revisionId)
      || typeof value.createdAt !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.createdAt)) fail('INVALID_REVISION_CURSOR');
  const createdAt = new Date(value.createdAt);
  if (!Number.isFinite(+createdAt) || createdAt.toISOString() !== value.createdAt) fail('INVALID_REVISION_CURSOR');
  return { pageSize, before: { createdAt, revisionId: value.revisionId } };
}
/** Encode API DTOs as raw JSON bytes; native JSON.stringify would erase -0. */
function apiJson(value) {
  const active = new Set(); let nodes = 0;
  function normalize(item, depth) {
    if (++nodes > 100000 || depth > 64) fail('API_SERIALIZATION_LIMIT', 500);
    if (item instanceof Date) {
      if (!Number.isFinite(+item)) fail('INVALID_API_DATE', 500);
      return item.toISOString();
    }
    if (item === null || typeof item !== 'object') return item;
    if (active.has(item)) fail('INVALID_API_DTO', 500);
    active.add(item);
    try {
      if (Array.isArray(item)) return Array.from(item, child => normalize(child, depth + 1));
      if (!plain(item)) fail('INVALID_API_DTO', 500);
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, normalize(child, depth + 1)]));
    } finally { active.delete(item); }
  }
  let encoded;
  try { encoded = canonicalJson(normalize(value, 0)); }
  catch (error) { if (error instanceof CodeNaviError) throw error; fail('INVALID_API_DTO', 500); }
  if (Buffer.byteLength(encoded) > 16 * 1024 * 1024) fail('API_RESPONSE_LIMIT', 500);
  return Buffer.from(encoded, 'utf8');
}
/**
 * Constant-time equality for secrets. Both sides are hashed to a fixed length
 * first, so a length difference cannot leak through a short-circuit and the
 * comparison costs the same for a wrong prefix as for a wrong final byte.
 */
function sameSecret(expected, supplied) {
  if (typeof expected !== 'string' || typeof supplied !== 'string') return false;
  if (expected === '' || supplied === '') return false;
  const left = createHash('sha256').update(expected).digest();
  const right = createHash('sha256').update(supplied).digest();
  return timingSafeEqual(left, right);
}

function assertSameOrigin(request, sessionToken, suppliedToken) {
  const headers = request.headers || {};
  const contentType = String(headers['content-type'] || '').split(';')[0].toLowerCase();
  if (contentType !== 'application/json') fail('JSON_REQUIRED', 415);
  if (!sameSecret(sessionToken, suppliedToken)) fail('CSRF', 403);
  const candidate = headers.origin || headers.referer;
  if (!candidate) fail('ORIGIN_REQUIRED', 403);
  try {
    const url = new URL(candidate);
    if (!['https:', 'http:'].includes(url.protocol) || url.host !== request.host) fail('ORIGIN_MISMATCH', 403);
  } catch { fail('ORIGIN_MISMATCH', 403); }
  if (headers['sec-fetch-site'] === 'cross-site') fail('ORIGIN_MISMATCH', 403);
}
function validateLimits(limits) {
  if (!plain(limits)) fail('INVALID_LIMITS');
  const maxima = { cpuMs: 30000, wallMs: 60000, memoryMb: 2048, pids: 128,
    outputBytes: 4 * 1024 * 1024, compileMs: 60000, maxSourceBytes: MAX_SOURCE_BYTES };
  const result = {};
  for (const [key, maximum] of Object.entries(maxima)) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > maximum) fail(`INVALID_LIMIT_${key}`);
    result[key] = limits[key];
  }
  if (result.wallMs < result.cpuMs) fail('INVALID_WALL_LIMIT');
  return result;
}
module.exports = {
  CONTRACT_VERSION, CodeNaviError, fail, plain, own, string, boundedJson, digest, isCustomRun,
  normalizeCustomInput, tokenHash, newLease, literalSearchPattern, revisionPageCursor, parseRevisionPage,
  REVISION_ID_PATTERN,
  apiJson, assertSameOrigin, validateLimits, validateAlgorithmSpec,
  MODES, RUNTIME_IDS, VERDICT_IDS, ALGORITHM_MODES, EXECUTION_FAILURES,
  MAX_MANIFEST_BYTES, MAX_SOURCE_BYTES, ACTIVE, TERMINAL,
};
