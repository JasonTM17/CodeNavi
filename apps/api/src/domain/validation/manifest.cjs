'use strict';
const {
  CONTRACT_VERSION, MODES, ALGORITHM_MODES, MAX_SOURCE_BYTES,
  fail, plain, own, string, boundedJson, validateLimits, validateAlgorithmSpec,
} = require('./primitives.cjs');
const {
  runtimesForMode, assertModeRuntimePair,
} = require('../../../../../packages/contracts/index.cjs');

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
  // The canonical contracts table decides which runtime may be scored in which
  // mode; the error code is unchanged so API responses stay byte-compatible.
  const runtimes = runtimesForMode(manifest.mode);
  if (manifest.runtimes.some((r) => !runtimes.includes(r))) fail('RUNTIME_MODE_MISMATCH');
  for (const runtimeId of manifest.runtimes) {
    try { assertModeRuntimePair(manifest.mode, runtimeId); } catch { fail('RUNTIME_MODE_MISMATCH'); }
  }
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
module.exports = { validateManifest };
