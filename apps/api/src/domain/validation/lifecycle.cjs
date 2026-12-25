'use strict';
const { fail, tokenHash, ACTIVE, CONTRACT_VERSION } = require('./primitives.cjs');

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
module.exports = {
  claimFilter, fenceFilter, mayFinalize, certificateValid, certificateValidForRuntime, assertImportPath,
};
