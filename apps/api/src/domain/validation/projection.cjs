'use strict';
const {
  fail, plain, own, boundedJson, digest, isCustomRun, ALGORITHM_MODES, VERDICT_IDS, EXECUTION_FAILURES,
  validateLimits, validateAlgorithmSpec,
} = require('./primitives.cjs');
const { canonicalJson, sanitizeSystemDesignPreview, sanitizeDesignPatternPreview } = require('../../../../../packages/contracts/index.cjs');
const { sanitizeCustomRunOutput } = require('../../../../../packages/judge-algorithm/src/custom-run.ts');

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
  if ((c.mode === 'system_design' || c.mode === 'design_pattern')
      && c.purpose === 'submit' && c.lifecycle === 'finished' && c.verdict === 'AC') {
    if (Number.isSafeInteger(c.stars) && c.stars >= 1 && c.stars <= 3) dto.stars = c.stars;
    if (c.mode === 'system_design'
        && typeof c.monthlyCostUsd === 'number' && Number.isFinite(c.monthlyCostUsd) && c.monthlyCostUsd >= 0) {
      dto.monthlyCostUsd = c.monthlyCostUsd;
    }
  }
  if (c.sourceErased === true) {
    dto.sourceErased = true;
    if (typeof c.sourceErasedAt === 'string') dto.sourceErasedAt = c.sourceErasedAt;
  }
  if (includeSource) {
    dto.source = c.sourceErased === true ? null : (typeof record.code === 'string' ? record.code : null);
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
module.exports = {
  publicProblem, publicRecord, publicSqlRunPreview, sanitizeResult,
  publicSystemDesignSpec, publicDesignPatternSpec, sanitizeCustomRunResult,
};
