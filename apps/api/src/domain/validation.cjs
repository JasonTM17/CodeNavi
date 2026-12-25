'use strict';
const { createHash, randomBytes } = require('node:crypto');
const {
  CONTRACT_VERSION, EXECUTION_MODES, ALGORITHM_MODES: CONTRACT_ALGORITHM_MODES, RUNTIMES, VERDICTS,
  canonicalJson, sha256, sanitizeSystemDesignPreview, sanitizeDesignPatternPreview,
} = require('../../../../packages/contracts/index.cjs');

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
const { validateAlgorithmSpec } = require('../../../../packages/judge-algorithm/src/contract.ts');
const { validateCustomInput, sanitizeCustomRunOutput } = require('../../../../packages/judge-algorithm/src/custom-run.ts');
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
function assertSameOrigin(request, sessionToken, suppliedToken) {
  const headers = request.headers || {};
  const contentType = String(headers['content-type'] || '').split(';')[0].toLowerCase();
  if (contentType !== 'application/json') fail('JSON_REQUIRED', 415);
  if (!sessionToken || typeof suppliedToken !== 'string' || sessionToken !== suppliedToken) fail('CSRF', 403);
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
function validateManifest(manifest) {
  boundedJson(manifest);
  if (!plain(manifest) || manifest.contractVersion !== CONTRACT_VERSION) fail('UNSUPPORTED_CONTRACT');
  if (!MODES.includes(manifest.mode)) fail('INVALID_MODE');
  string(manifest.title, 'TITLE', 300);
  if (!plain(manifest.statement) || !manifest.statement.vi) fail('VIETNAMESE_STATEMENT_REQUIRED');
  for (const [locale, text] of Object.entries(manifest.statement)) {
    if (!['vi', 'en'].includes(locale)) fail('INVALID_LOCALE');
    string(text, 'STATEMENT', 256 * 1024);
  }
  if (!Array.isArray(manifest.runtimes) || !manifest.runtimes.length || new Set(manifest.runtimes).size !== manifest.runtimes.length) fail('INVALID_RUNTIMES');
  const runtimes = manifest.mode === 'sql_query'
    ? ['postgresql', 'mysql']
    : manifest.mode === 'system_design'
      ? ['sysdesign_sim']
      : ['cpp', 'python', 'java', 'javascript'];
  if (manifest.runtimes.some((r) => !runtimes.includes(r))) fail('RUNTIME_MODE_MISMATCH');
  if (manifest.mode === 'system_design' && (manifest.runtimes.length !== 1 || manifest.runtimes[0] !== 'sysdesign_sim')) {
    fail('RUNTIME_MODE_MISMATCH');
  }
  if (manifest.tags && (!Array.isArray(manifest.tags) || manifest.tags.length > 20
      || manifest.tags.some((t) => typeof t !== 'string' || t.length > 50))) fail('INVALID_TAGS');
  if (!['easy', 'medium', 'hard'].includes(manifest.difficulty)) fail('INVALID_DIFFICULTY');
  if (!plain(manifest.provenance) || !manifest.provenance.license || !manifest.provenance.author || !manifest.provenance.origin) fail('PROVENANCE_REQUIRED');
  validateLimits(manifest.limits);
  if (!Array.isArray(manifest.samples) || manifest.samples.length < 1 || manifest.samples.length > 20) fail('SAMPLES_REQUIRED');
  if (!Array.isArray(manifest.testcases) || manifest.testcases.length < 1 || manifest.testcases.length > 500) fail('TESTCASES_REQUIRED');
  const ids = new Set();
  for (const test of manifest.testcases) {
    if (!plain(test) || typeof test.hidden !== 'boolean' || !own(test, 'input') || !own(test, 'expected')) fail('INVALID_TESTCASE');
    string(test.id, 'TESTCASE_ID', 100);
    if (ids.has(test.id)) fail('DUPLICATE_TESTCASE_ID');
    ids.add(test.id);
    if (manifest.mode === 'stdin_stdout' && (typeof test.input !== 'string' || typeof test.expected !== 'string')) fail('INVALID_STDIO_CASE');
  }
  if (!manifest.testcases.some((t) => t.hidden)) fail('HIDDEN_TEST_REQUIRED');
  for (const sample of manifest.samples) {
    if (!plain(sample) || !own(sample, 'input') || !own(sample, 'expected')) fail('INVALID_SAMPLE');
  }
  for (const runtimeId of manifest.runtimes) {
    string(manifest.starterCode?.[runtimeId], 'STARTER_CODE', MAX_SOURCE_BYTES);
    string(manifest.referenceSolutions?.[runtimeId], 'REFERENCE_SOLUTION', MAX_SOURCE_BYTES);
    if (!Array.isArray(manifest.mutantSolutions?.[runtimeId]) || !manifest.mutantSolutions[runtimeId].length) fail('MUTANT_REQUIRED');
    for (const source of manifest.mutantSolutions[runtimeId]) string(source, 'MUTANT_SOURCE', MAX_SOURCE_BYTES);
  }
  if (ALGORITHM_MODES.includes(manifest.mode)) {
    try { if (validateAlgorithmSpec(manifest.algorithm).mode !== manifest.mode) fail('ALGORITHM_MODE_MISMATCH'); }
    catch { fail('INVALID_ALGORITHM_CONTRACT'); }
  }
  if (manifest.mode === 'sql_query') {
    if (!plain(manifest.sql) || !plain(manifest.sql.dialects)
        || Object.keys(manifest.sql).some((key) => !['publicSchema', 'dialects'].includes(key))) fail('SQL_CONTRACT_REQUIRED');
    string(manifest.sql.publicSchema, 'SQL_PUBLIC_SCHEMA', 256 * 1024);
    if (Object.keys(manifest.sql.dialects).some((runtime) => !manifest.runtimes.includes(runtime))) fail('UNDECLARED_SQL_DIALECT');
    if (manifest.testcases.filter((test) => test.hidden).length < 3) fail('THREE_HIDDEN_SQL_DATASETS_REQUIRED');
    for (const runtime of manifest.runtimes) {
      const spec = manifest.sql.dialects[runtime];
      if (!plain(spec) || spec.dialect !== runtime || !Array.isArray(spec.tables) || !spec.tables.length
          || !Array.isArray(spec.columns) || !spec.columns.length || spec.columns.length > 64) fail('INVALID_SQL_SPEC');
      for (const test of [...manifest.samples, ...manifest.testcases]) {
        const input = test.input?.[runtime], expected = test.expected?.[runtime];
        if (!plain(input) || Object.keys(input).some((key) => !['schema', 'seed'].includes(key))
            || !Array.isArray(input.schema) || !input.schema.length || !Array.isArray(input.seed)
            || [...input.schema, ...input.seed].some((sql) => typeof sql !== 'string' || Buffer.byteLength(sql) > 256 * 1024)
            || !plain(expected) || !Array.isArray(expected.columns) || !Array.isArray(expected.rows)) fail('INVALID_SQL_DATASET');
      }
    }
  }
  if (manifest.mode === 'system_design') validateSystemDesignSpec(manifest.systemDesign);
  if (manifest.mode === 'design_pattern') validateDesignPatternSpec(manifest.designPattern);
  return JSON.parse(boundedJson(manifest));
}
function validateSystemDesignSpec(spec) {
  const allowed = ['version', 'world', 'worldTitle', 'scenarioBrief', 'sla', 'allowedComponents',
    'publicWaves', 'hiddenWaves', 'starterTopology', 'hiddenFaultSchedules', 'faultSchedules'];
  if (!plain(spec) || Object.keys(spec).some((key) => !allowed.includes(key))) fail('INVALID_SYSTEM_DESIGN_CONTRACT');
  if (spec.version !== 1) fail('INVALID_SYSTEM_DESIGN_VERSION');
  string(spec.world, 'SYSTEM_DESIGN_WORLD', 100);
  string(spec.worldTitle, 'SYSTEM_DESIGN_WORLD_TITLE', 300);
  string(spec.scenarioBrief, 'SYSTEM_DESIGN_SCENARIO_BRIEF', 64 * 1024);
  if (!plain(spec.sla) || !Object.keys(spec.sla).length) fail('INVALID_SYSTEM_DESIGN_SLA');
  if (!Array.isArray(spec.allowedComponents) || !spec.allowedComponents.length || spec.allowedComponents.length > 64) {
    fail('INVALID_SYSTEM_DESIGN_COMPONENTS');
  }
  for (const comp of spec.allowedComponents) {
    const ok = (typeof comp === 'string' && comp.length > 0 && Buffer.byteLength(comp) <= 100)
      || (plain(comp) && (typeof comp.type === 'string' || typeof comp.id === 'string' || typeof comp.kind === 'string'));
    if (!ok) fail('INVALID_SYSTEM_DESIGN_COMPONENTS');
  }
  if (!Array.isArray(spec.publicWaves) || !spec.publicWaves.length || spec.publicWaves.length > 20) {
    fail('INVALID_SYSTEM_DESIGN_PUBLIC_WAVES');
  }
  for (const wave of spec.publicWaves) {
    if (!plain(wave)) fail('INVALID_SYSTEM_DESIGN_PUBLIC_WAVES');
    string(wave.id ?? wave.waveId, 'SYSTEM_DESIGN_WAVE_ID', 100);
  }
  if (!Array.isArray(spec.hiddenWaves) || !spec.hiddenWaves.length || spec.hiddenWaves.length > 50) {
    fail('INVALID_SYSTEM_DESIGN_HIDDEN_WAVES');
  }
  for (const wave of spec.hiddenWaves) {
    if (!plain(wave)) fail('INVALID_SYSTEM_DESIGN_HIDDEN_WAVES');
    string(wave.id ?? wave.waveId, 'SYSTEM_DESIGN_WAVE_ID', 100);
  }
  if (!plain(spec.starterTopology)) fail('INVALID_SYSTEM_DESIGN_TOPOLOGY');
}
function validateDesignPatternSpec(spec) {
  const allowed = ['version', 'patternId', 'patternName', 'patternFamily', 'antiPattern', 'umlGraph',
    'sequenceSteps', 'tradeoffs', 'structuralRules', 'phases', 'hiddenTestVectors', 'ocpProbeHarnesses'];
  if (!plain(spec) || Object.keys(spec).some((key) => !allowed.includes(key))) fail('INVALID_DESIGN_PATTERN_CONTRACT');
  if (spec.version !== 1) fail('INVALID_DESIGN_PATTERN_VERSION');
  string(spec.patternId, 'DESIGN_PATTERN_ID', 100);
  string(spec.patternName, 'DESIGN_PATTERN_NAME', 200);
  string(spec.patternFamily, 'DESIGN_PATTERN_FAMILY', 100);
  if (typeof spec.antiPattern === 'string') string(spec.antiPattern, 'DESIGN_PATTERN_ANTI_PATTERN', 64 * 1024);
  else if (!plain(spec.antiPattern) || !Object.keys(spec.antiPattern).length) fail('INVALID_DESIGN_PATTERN_ANTI_PATTERN');
  if (!plain(spec.umlGraph)) fail('INVALID_DESIGN_PATTERN_UML');
  if (!Array.isArray(spec.sequenceSteps) || !spec.sequenceSteps.length || spec.sequenceSteps.length > 100) {
    fail('INVALID_DESIGN_PATTERN_SEQUENCE');
  }
  const validTradeoffs = (plain(spec.tradeoffs) && Object.keys(spec.tradeoffs).length > 0)
    || (Array.isArray(spec.tradeoffs) && spec.tradeoffs.length > 0 && spec.tradeoffs.length <= 64);
  if (!validTradeoffs) fail('INVALID_DESIGN_PATTERN_TRADEOFFS');
  if (!Array.isArray(spec.structuralRules) || !spec.structuralRules.length || spec.structuralRules.length > 64) {
    fail('INVALID_DESIGN_PATTERN_RULES');
  }
  if (!plain(spec.phases) || !Object.keys(spec.phases).length) fail('INVALID_DESIGN_PATTERN_PHASES');
}
function stripHiddenKeys(value, blockedKeys) {
  if (Array.isArray(value)) {
    return value
      .filter((item) => !(plain(item) && item.hidden === true))
      .map((item) => stripHiddenKeys(item, blockedKeys));
  }
  if (!plain(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key.toLowerCase().startsWith('hidden') || blockedKeys.has(key)) continue;
    if (key === 'faultSchedule' && plain(child) && child.hidden === true) continue;
    out[key] = stripHiddenKeys(child, blockedKeys);
  }
  return out;
}
function publicSystemDesignSpec(raw) {
  if (!plain(raw)) return null;
  const spec = JSON.parse(boundedJson(raw));
  const blocked = new Set(['hiddenWaves', 'hiddenFaultSchedules', 'hiddenFaultSchedule', 'hiddenFaults']);
  const out = {
    version: spec.version,
    world: spec.world,
    worldTitle: spec.worldTitle,
    scenarioBrief: spec.scenarioBrief,
    sla: spec.sla,
    allowedComponents: spec.allowedComponents,
    publicWaves: Array.isArray(spec.publicWaves)
      ? spec.publicWaves.map((w) => stripHiddenKeys(w, blocked))
      : [],
    starterTopology: stripHiddenKeys(spec.starterTopology, blocked),
  };
  if (Array.isArray(spec.faultSchedules)) {
    const publicFaults = spec.faultSchedules.filter((f) => !(plain(f) && f.hidden === true));
    if (publicFaults.length) out.faultSchedules = publicFaults.map((f) => stripHiddenKeys(f, blocked));
  }
  return out;
}
function publicDesignPatternSpec(raw) {
  if (!plain(raw)) return null;
  const spec = JSON.parse(boundedJson(raw));
  const phaseBlocked = new Set([
    'probeHarness', 'probeHarnesses', 'harness', 'hiddenHarness', 'testVectors', 'hiddenTestVectors',
    'vectors', 'probes', 'hiddenProbes', 'ocpProbeHarness', 'ocpProbeHarnesses', 'ocpProbes',
    'expected', 'reference', 'oracle', 'testcases', 'cases',
  ]);
  const phaseCBlocked = new Set([...phaseBlocked, 'source', 'code']);
  const phases = {};
  if (plain(spec.phases)) {
    for (const [key, value] of Object.entries(spec.phases)) {
      if (plain(value) && value.hidden === true) continue;
      if (key.toLowerCase().startsWith('hidden')) continue;
      const isPhaseC = ['phaseC', 'ocpProbe', 'ocpProbes'].includes(key);
      phases[key] = stripHiddenKeys(value, isPhaseC ? phaseCBlocked : phaseBlocked);
    }
  }
  return {
    version: spec.version,
    patternId: spec.patternId,
    patternName: spec.patternName,
    patternFamily: spec.patternFamily,
    antiPattern: stripHiddenKeys(spec.antiPattern, phaseBlocked),
    umlGraph: stripHiddenKeys(spec.umlGraph, phaseBlocked),
    sequenceSteps: stripHiddenKeys(spec.sequenceSteps, phaseBlocked),
    tradeoffs: stripHiddenKeys(spec.tradeoffs, phaseBlocked),
    structuralRules: stripHiddenKeys(spec.structuralRules, phaseBlocked),
    phases,
  };
}
function publicEditorial(raw) {
  if (!plain(raw)) return null;
  const out = {};
  for (const locale of ['vi', 'en']) {
    const text = raw[locale];
    if (typeof text === 'string' && text.length && Buffer.byteLength(text, 'utf8') <= 16 * 1024) {
      out[locale] = text;
    }
  }
  return Object.keys(out).length ? out : null;
}
function publicProblem(revision, nativeProblem, state = {}) {
  const m = revision.manifest;
  return {
    problemId: nativeProblem.docId,
    revisionId: revision._id,
    title: m.title,
    statement: { vi: m.statement.vi, ...(m.statement.en ? { en: m.statement.en } : {}) },
    editorial: publicEditorial(m.editorial),
    mode: m.mode,
    runtimes: [...m.runtimes],
    tags: [...(m.tags || [])],
    difficulty: m.difficulty,
    constraints: typeof m.constraints === 'string' ? m.constraints : '',
    samples: m.samples.map((s) => ({ input: s.input, expected: s.expected,
      ...(typeof s.explanation === 'string' ? { explanation: s.explanation } : {}) })),
    starterCode: Object.fromEntries(m.runtimes.map((r) => [r, m.starterCode[r]])),
    algorithm: ALGORITHM_MODES.includes(m.mode) && m.algorithm ? validateAlgorithmSpec(m.algorithm) : null,
    sqlSchema: typeof m.sql?.publicSchema === 'string' ? m.sql.publicSchema : null,
    world: m.mode === 'system_design' && typeof m.systemDesign?.world === 'string' ? m.systemDesign.world : null,
    patternFamily: m.mode === 'design_pattern' && typeof m.designPattern?.patternFamily === 'string' ? m.designPattern.patternFamily : null,
    bestStars: m.mode === 'system_design'
      ? (Number.isSafeInteger(state.bestStars) && state.bestStars >= 0 && state.bestStars <= 3 ? state.bestStars : 0)
      : null,
    systemDesign: m.mode === 'system_design' ? publicSystemDesignSpec(m.systemDesign) : null,
    designPattern: m.mode === 'design_pattern' ? publicDesignPatternSpec(m.designPattern) : null,
    limits: validateLimits(m.limits),
    provenance: { author: m.provenance.author, license: m.provenance.license, origin: m.provenance.origin },
    bookmarked: !!state.bookmarked,
    progress: state.progress || 'unattempted',
  };
}
const SQL_CELL_TYPES = ['integer', 'decimal', 'float', 'boolean', 'text', 'date', 'timestamp', 'instant'];
function sqlPreviewTable(table) {
  if (!plain(table) || !Array.isArray(table.columns) || !table.columns.length || table.columns.length > 64
      || !Array.isArray(table.rows) || !Number.isSafeInteger(table.totalRows) || table.totalRows < table.rows.length) return null;
  const columns = [];
  for (const column of table.columns) {
    if (!plain(column) || typeof column.name !== 'string' || !column.name.length || Buffer.byteLength(column.name) > 256
        || !SQL_CELL_TYPES.includes(column.type) || typeof column.nullable !== 'boolean') return null;
    columns.push({ name: column.name, type: column.type, nullable: column.nullable });
  }
  const output = { columns, rows: [], totalRows: table.totalRows, truncated: !!table.truncated || table.rows.length > 20 };
  for (const row of table.rows.slice(0, 20)) {
    if (!Array.isArray(row) || row.length !== columns.length) return null;
    const cells = [];
    for (let index = 0; index < row.length; index++) {
      const cell = row[index];
      if (!plain(cell) || Object.keys(cell).some((key) => !['type', 'value', 'truncated'].includes(key))) return null;
      if (cell.type === 'null') {
        if (Object.hasOwn(cell, 'value')) return null;
        cells.push({ type: 'null' });
        continue;
      }
      if (cell.type !== columns[index].type) return null;
      if (cell.type === 'boolean') {
        if (typeof cell.value !== 'boolean') return null;
        cells.push({ type: 'boolean', value: cell.value });
        continue;
      }
      if (typeof cell.value !== 'string') return null;
      let value = cell.value, truncated = cell.truncated === true;
      if (cell.type === 'text') {
        if (Buffer.byteLength(value) > 512) {
          let bytes = 0;
          const prefix = [];
          for (const character of value) {
            const size = Buffer.byteLength(character);
            if (bytes + size > 512) break;
            prefix.push(character); bytes += size;
          }
          value = prefix.join(''); truncated = true;
        }
      } else {
        if (Buffer.byteLength(value) > 1024) return null;
        if (cell.type === 'integer' && !/^-?(?:0|[1-9][0-9]*)$/.test(value)) return null;
        if (['decimal', 'float'].includes(cell.type) && !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(value)) return null;
      }
      cells.push({ type: cell.type, value, ...(truncated ? { truncated: true } : {}) });
      if (truncated) output.truncated = true;
    }
    output.rows.push(cells);
    if (Buffer.byteLength(canonicalJson(output)) > 64 * 1024) {
      output.rows.pop(); output.truncated = true; break;
    }
  }
  if (output.rows.length < output.totalRows) output.truncated = true;
  return output;
}
/** Only the first public Run sample may contribute an actual-table preview. */
function publicSqlRunPreview(feedback, manifest, runtimeId, purpose) {
  if (purpose !== 'run' || manifest?.mode !== 'sql_query' || !manifest.runtimes?.includes(runtimeId)
      || !Array.isArray(manifest.samples) || !manifest.samples.length || !Array.isArray(feedback)
      || !feedback.length || feedback.length > manifest.samples.length) return null;
  const sampleIds = new Set(manifest.samples.map((_, index) => `sample-${index + 1}`));
  const seen = new Set();
  for (const item of feedback) {
    if (!plain(item) || !sampleIds.has(item.datasetId) || seen.has(item.datasetId)) return null;
    seen.add(item.datasetId);
  }
  const first = feedback.find((item) => item.datasetId === 'sample-1');
  if (!first) return null;
  const preview = sqlPreviewTable(first.actual);
  return preview ? { datasetId: 'sample-1', ...preview } : null;
}
function publicRecord(record, includeSource = false) {
  const c = record.codenavi;
  const custom = isCustomRun(c);
  const dto = {
    recordId: String(record._id), problemId: record.pid, revisionId: c.revisionId,
    runtimeId: c.runtimeId, mode: c.mode, purpose: c.purpose,
    lifecycle: c.lifecycle, generation: c.generation, sequence: c.sequence,
    verdict: c.lifecycle === 'finished' ? c.verdict : null,
    reasonCode: c.lifecycle === 'finished' ? c.reasonCode || null : null,
    timeMs: Math.max(0, Number(record.time) || 0), memoryKiB: Math.max(0, Number(record.memory) || 0),
    createdAt: c.createdAt, updatedAt: c.updatedAt, cleanupPending: !!c.cleanupPending,
  };
  if (c.purpose === 'run') dto.runKind = custom ? 'custom' : 'samples';
  if (custom && c.lifecycle === 'finished' && ['completed', 'failed'].includes(c.executionStatus)) {
    dto.executionStatus = c.executionStatus;
  }
  if (c.mode === 'system_design' && c.purpose === 'submit' && c.lifecycle === 'finished' && c.verdict === 'AC') {
    if (Number.isSafeInteger(c.stars) && c.stars >= 1 && c.stars <= 3) dto.stars = c.stars;
    if (typeof c.monthlyCostUsd === 'number' && Number.isFinite(c.monthlyCostUsd) && c.monthlyCostUsd >= 0) {
      dto.monthlyCostUsd = c.monthlyCostUsd;
    }
  }
  if (includeSource) {
    dto.source = record.code;
    // This flag is used only after the native owner/staff code-read permission
    // check. List/history callers never receive custom input or raw output.
    if (custom && own(c, 'customInput')) {
      try {
        const input = JSON.parse(boundedJson(c.customInput, 65536));
        if (digest(input) === c.customInputDigest) {
          dto.customInput = input;
          if (c.lifecycle === 'finished' && c.executionStatus === 'completed' && c.verdict === null) {
            dto.runOutput = sanitizeCustomRunOutput(c.runOutput);
          }
        }
      } catch { /* A damaged snapshot/output cannot expand the public DTO. */ }
    }
    if (c.mode === 'system_design' && c.lifecycle === 'finished' && own(c, 'systemDesignPreview')) {
      try {
        dto.systemDesignPreview = sanitizeSystemDesignPreview(c.systemDesignPreview, c.purpose);
      } catch { /* A damaged preview cannot expand the public DTO. */ }
    }
    if (c.mode === 'design_pattern' && c.lifecycle === 'finished' && own(c, 'designPatternPreview')) {
      try {
        dto.designPatternPreview = sanitizeDesignPatternPreview(c.designPatternPreview, c.purpose);
      } catch { /* A damaged preview cannot expand the public DTO. */ }
    }
  }
  if (c.purpose === 'run' && c.mode === 'sql_query' && c.lifecycle === 'finished' && c.preview?.datasetId === 'sample-1') {
    const preview = sqlPreviewTable(c.preview);
    if (preview) dto.preview = { datasetId: 'sample-1', ...preview };
  }
  // No internal lease, hidden testcase, or judge diagnostic enters this projection.
  return dto;
}
function safeReason(value) { return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/.test(value) ? value : 'JUDGE_RESULT'; }
function sanitizeResult(result) {
  if (!plain(result) || !VERDICT_IDS.includes(result.verdict)) fail('INVALID_WORKER_RESULT', 500);
  const bounded = (n, max) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max ? n : 0;
  return { verdict: result.verdict, reasonCode: safeReason(result.reasonCode || result.reason),
    timeMs: bounded(result.timeMs, 86400000), memoryKiB: bounded(result.memoryKiB, 16 * 1024 * 1024),
    passed: bounded(result.passed, 500), total: bounded(result.total, 500) };
}
function sanitizeCustomRunResult(result, context) {
  if (!isCustomRun(context) || !plain(result)
      || Object.keys(result).some(key => !['verdict', 'executionStatus', 'reasonCode', 'timeMs', 'memoryKiB', 'runOutput'].includes(key))) {
    fail('INVALID_WORKER_RESULT', 500);
  }
  const completed = result.verdict === null && result.executionStatus === 'completed'
    && result.reasonCode === 'CUSTOM_RUN_COMPLETED';
  const failed = EXECUTION_FAILURES.includes(result.verdict) && result.executionStatus === 'failed' && !own(result, 'runOutput');
  if (!completed && !failed) fail('INVALID_WORKER_RESULT', 500);
  const bounded = (n, max) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= max ? n : 0;
  const output = { verdict: result.verdict, executionStatus: completed ? 'completed' : 'failed',
    reasonCode: completed ? 'CUSTOM_RUN_COMPLETED' : safeReason(result.reasonCode),
    timeMs: bounded(result.timeMs, 86400000), memoryKiB: bounded(result.memoryKiB, 16 * 1024 * 1024) };
  if (completed) {
    try { output.runOutput = sanitizeCustomRunOutput(result.runOutput); }
    catch { fail('INVALID_WORKER_RESULT', 500); }
  }
  return output;
}
function claimFilter(recordId, domainId, generation, now) {
  return { _id: recordId, domainId, 'codenavi.generation': generation, 'codenavi.lifecycle': 'queued',
    'codenavi.retryCount': { $lt: 3 }, 'codenavi.cleanupPending': { $ne: true } };
}
function fenceFilter(identity, now, sequence) {
  return { _id: identity.recordId, domainId: identity.domainId,
    'codenavi.attemptId': identity.attemptId, 'codenavi.generation': identity.generation,
    'codenavi.leaseHash': tokenHash(identity.leaseToken), 'codenavi.leaseUntil': { $gt: now },
    'codenavi.lifecycle': { $in: ACTIVE.filter((s) => s !== 'queued') },
    'codenavi.sequence': { $lt: sequence } };
}
function mayFinalize(state, identity, now, sequence) {
  return state.attemptId === identity.attemptId && state.generation === identity.generation
    && state.leaseHash === tokenHash(identity.leaseToken) && new Date(state.leaseUntil) > now
    && ACTIVE.includes(state.lifecycle) && state.lifecycle !== 'queued' && state.sequence < sequence;
}
function certificateValidForRuntime(revision, runtimeId, capabilities) {
  const cert = revision.certificate;
  if (!cert || cert.manifestDigest !== revision.digest || cert.contractVersion !== CONTRACT_VERSION) return false;
  const capability = capabilities.get(`${revision.manifest.mode}:${runtimeId}`);
  const attestation = cert.runtimes?.[runtimeId];
  return !!capability?.verified && !!capability?.cancellationSafe && !!attestation?.referencePassed && !!attestation?.mutantsRejected
    && attestation.executorVersion === capability.version && attestation.runtimeDigest === capability.runtimeDigest;
}
function certificateValid(revision, capabilities) {
  const cert = revision.certificate;
  if (!cert || cert.manifestDigest !== revision.digest || cert.contractVersion !== CONTRACT_VERSION) return false;
  return revision.manifest.runtimes.every((runtimeId) => certificateValidForRuntime(revision, runtimeId, capabilities));
}
function assertImportPath(name) {
  if (typeof name !== 'string' || !name.length || name.length > 256 || name.startsWith('/')
      || name.includes('\\') || name.includes('\0') || name.includes(':')
      || name.split('/').some((s) => !s || s === '.' || s === '..')) fail('UNSAFE_ARCHIVE_PATH');
  return name;
}
module.exports = { CodeNaviError, fail, plain, string, boundedJson, digest, tokenHash, newLease,
  literalSearchPattern, revisionPageCursor, parseRevisionPage, apiJson, assertSameOrigin, validateLimits, validateManifest, publicProblem, publicRecord, publicSqlRunPreview, sanitizeResult,
  publicSystemDesignSpec, publicDesignPatternSpec, sanitizeSystemDesignPreview, sanitizeDesignPatternPreview,
  isCustomRun, normalizeCustomInput, sanitizeCustomRunResult,
  claimFilter, fenceFilter, mayFinalize, certificateValid, certificateValidForRuntime, assertImportPath,
  MODES, ALGORITHM_MODES, ACTIVE, TERMINAL, MAX_MANIFEST_BYTES, MAX_SOURCE_BYTES };
