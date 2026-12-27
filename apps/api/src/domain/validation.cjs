'use strict';
// Public facade for domain rules; implementation lives under ./validation/ by concern.
const contracts = require('../../../../packages/contracts/index.cjs');
const primitives = require('./validation/primitives.cjs');
const manifest = require('./validation/manifest.cjs');
const projection = require('./validation/projection.cjs');
const lifecycle = require('./validation/lifecycle.cjs');

module.exports = {
  CodeNaviError: primitives.CodeNaviError,
  fail: primitives.fail,
  plain: primitives.plain,
  string: primitives.string,
  boundedJson: primitives.boundedJson,
  digest: primitives.digest,
  tokenHash: primitives.tokenHash,
  newLease: primitives.newLease,
  literalSearchPattern: primitives.literalSearchPattern,
  revisionPageCursor: primitives.revisionPageCursor,
  parseRevisionPage: primitives.parseRevisionPage,
  REVISION_ID_PATTERN: primitives.REVISION_ID_PATTERN,
  apiJson: primitives.apiJson,
  assertSameOrigin: primitives.assertSameOrigin,
  validateLimits: primitives.validateLimits,
  validateManifest: manifest.validateManifest,
  publicProblem: projection.publicProblem,
  publicRecord: projection.publicRecord,
  publicSqlRunPreview: projection.publicSqlRunPreview,
  sanitizeResult: projection.sanitizeResult,
  publicSystemDesignSpec: projection.publicSystemDesignSpec,
  publicDesignPatternSpec: projection.publicDesignPatternSpec,
  sanitizeSystemDesignPreview: contracts.sanitizeSystemDesignPreview,
  sanitizeDesignPatternPreview: contracts.sanitizeDesignPatternPreview,
  isCustomRun: primitives.isCustomRun,
  normalizeCustomInput: primitives.normalizeCustomInput,
  sanitizeCustomRunResult: projection.sanitizeCustomRunResult,
  claimFilter: lifecycle.claimFilter,
  fenceFilter: lifecycle.fenceFilter,
  mayFinalize: lifecycle.mayFinalize,
  certificateValid: lifecycle.certificateValid,
  certificateValidForRuntime: lifecycle.certificateValidForRuntime,
  assertImportPath: lifecycle.assertImportPath,
  MODES: primitives.MODES,
  ALGORITHM_MODES: primitives.ALGORITHM_MODES,
  ACTIVE: primitives.ACTIVE,
  TERMINAL: primitives.TERMINAL,
  MAX_MANIFEST_BYTES: primitives.MAX_MANIFEST_BYTES,
  MAX_SOURCE_BYTES: primitives.MAX_SOURCE_BYTES,
};
