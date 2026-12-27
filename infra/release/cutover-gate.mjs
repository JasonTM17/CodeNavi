/**
 * Phase 99 / TC-99 cutover rehearsal Go/No-Go gate (pure, offline).
 *
 * Purity and trust contract:
 * - Importing this module performs no filesystem, shell, docker, git or network access and reads no clock.
 * - `evaluateCutoverRehearsal` NEVER trusts self-declared booleans alone and NEVER recomputes or trusts
 *   `seqScanCount` from the dossier: it runs `countSeqScans` on every EXPLAIN plan itself.
 * - Trusted candidate digests come ONLY from `options.manifestReference` (an external reference supplied
 *   by the caller from a trusted channel). `dossier.manifestReference` is ignored even if present.
 * - `runRehearsalPlan` evaluates the gate BEFORE invoking any step of Phase 17. Any NO_GO throws
 *   `CutoverGateRefusalError` with `code === 'CUTOVER_REHEARSAL_NO_GO'` and runs zero steps.
 * - Phase 99 only authorizes a rehearsal on synthetic/offline evidence; `trafficSwitchAuthorized` must
 *   stay false and this module never performs a live traffic switch.
 */

import { createHash } from 'node:crypto';
import cutoverCatalog from '../../packages/contracts/operations/cutover-go-no-go-v1.json' with { type: 'json' };

export const CUTOVER_CATALOG = cutoverCatalog;
export const CATALOG_CHECKS = Object.freeze(cutoverCatalog.checks.map((c) => ({ ...c })));

const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const MAJOR_ORDINAL_RE = new RegExp(cutoverCatalog.rollbackVersionRule.majorOrdinalPattern);
const SEMVER_RE = new RegExp(cutoverCatalog.rollbackVersionRule.semverPattern);

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

function sha256Digest(label) {
    return `sha256:${createHash('sha256').update(label, 'utf8').digest('hex')}`;
}

/**
 * Count `Seq Scan` nodes in a PostgreSQL `EXPLAIN (FORMAT JSON)` document.
 * Accepts `[{ Plan: {...} }]`, `[{ 'Node Type': ... }]`, `{ Plan: {...} }` or a direct plan node.
 * Recurses through all nested `Plans` arrays (including SubPlan/InitPlan entries inside `Plans`).
 * If `hotTableNames` (Array or Set) is supplied, only Seq Scans on those relations are counted.
 */
export function countSeqScans(explainJson, hotTableNames = null) {
    const roots = [];
    const collectRoots = (input) => {
        if (!input || typeof input !== 'object') return;
        if (Array.isArray(input)) {
            for (const item of input) collectRoots(item);
            return;
        }
        if (typeof input['Node Type'] === 'string') {
            roots.push(input);
            return;
        }
        if (isPlainObject(input.Plan)) {
            roots.push(input.Plan);
            return;
        }
        if (Array.isArray(input.Plans)) roots.push(input);
    };
    collectRoots(explainJson);

    const tableFilter = hotTableNames === null || hotTableNames === undefined
        ? null
        : (hotTableNames instanceof Set ? hotTableNames : new Set(hotTableNames));

    let count = 0;

    const walk = (node, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 100) return;
        if (node['Node Type'] === 'Seq Scan') {
            if (tableFilter === null) {
                count += 1;
            } else {
                const rel = node['Relation Name'];
                const qualified = node['Schema'] ? `${node['Schema']}.${rel}` : rel;
                if (tableFilter.has(rel) || tableFilter.has(qualified)) count += 1;
            }
        }
        if (Array.isArray(node.Plans)) {
            for (const child of node.Plans) walk(child, depth + 1);
        }
    };

    for (const root of roots) walk(root);
    return count;
}

/** Parse PostgreSQL LSN "XXXXXXXX/YYYYYYYY" (1-8 hex digits each half) into BigInt. */
export function parsePgLsn(lsn) {
    if (typeof lsn !== 'string') throw new TypeError('LSN must be a string in XXXXXXXX/YYYYYYYY format');
    const match = /^([0-9A-Fa-f]{1,8})\/([0-9A-Fa-f]{1,8})$/.exec(lsn);
    if (!match) throw new TypeError('LSN must match 1-8 hex digits / 1-8 hex digits');
    return (BigInt(`0x${match[1]}`) << 32n) + BigInt(`0x${match[2]}`);
}

/** Compare two PostgreSQL LSNs: returns -1, 0 or 1. Accepts LSN strings or BigInt values from parsePgLsn. */
export function comparePgLsn(a, b) {
    const left = typeof a === 'bigint' ? a : parsePgLsn(a);
    const right = typeof b === 'bigint' ? b : parsePgLsn(b);
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
}

/** Parse release version strings "v14"/"14" (ordinal) or "1.2.3"/"v1.2.3" (semver). Returns null on invalid. */
export function parseReleaseVersion(version) {
    if (typeof version !== 'string') return null;
    const ordinalMatch = MAJOR_ORDINAL_RE.exec(version);
    if (ordinalMatch) {
        return { kind: 'ordinal', parts: [Number(ordinalMatch[1])], canonical: `v${Number(ordinalMatch[1])}` };
    }
    const semverMatch = SEMVER_RE.exec(version);
    if (semverMatch) {
        const parts = [Number(semverMatch[1]), Number(semverMatch[2]), Number(semverMatch[3])];
        return { kind: 'semver', parts, canonical: parts.join('.') };
    }
    return null;
}

export function compareReleaseVersions(a, b) {
    const pa = parseReleaseVersion(a);
    const pb = parseReleaseVersion(b);
    if (!pa || !pb || pa.kind !== pb.kind) throw new RangeError(`Versions cannot be compared: ${a}, ${b}`);
    for (let i = 0; i < pa.parts.length; i += 1) {
        if (pa.parts[i] < pb.parts[i]) return -1;
        if (pa.parts[i] > pb.parts[i]) return 1;
    }
    return 0;
}

/**
 * Rollback version rule (documented in catalog `rollbackVersionRule`):
 * - ordinal `vN` / `N` (N >= 2): target must be same kind and ordinal N - 1.
 * - semver `X.Y.Z`: target is patch-previous `X.Y.(Z-1)` (Z >= 1) or previous minor `X.(Y-1).z` (Y >= 1, z >= 0).
 */
export function isExpectedRollbackTarget(currentVersion, rollbackTargetVersion) {
    const current = parseReleaseVersion(currentVersion);
    const target = parseReleaseVersion(rollbackTargetVersion);
    if (!current || !target || current.kind !== target.kind) return false;
    if (current.kind === 'ordinal') {
        return current.parts[0] >= 2 && target.parts[0] === current.parts[0] - 1;
    }
    const [cx, cy, cz] = current.parts;
    const [tx, ty, tz] = target.parts;
    const patchStep = cx === tx && cy === ty && cz >= 1 && tz === cz - 1;
    const minorStep = cx === tx && cy >= 1 && ty === cy - 1 && tz >= 0;
    return patchStep || minorStep;
}

function validateHotQueryIds(queryResults, expectedIds) {
    if (!Array.isArray(queryResults) || queryResults.length !== expectedIds.length) {
        return { ok: false, reasonCode: 'HOT_QUERY_COUNT_INVALID', detail: `Expected exactly ${expectedIds.length} hot query results, got ${Array.isArray(queryResults) ? queryResults.length : 'non-array'}.` };
    }
    const seen = new Set();
    for (const item of queryResults) {
        if (!isPlainObject(item) || !expectedIds.includes(item.queryId) || seen.has(item.queryId)) {
            return { ok: false, reasonCode: 'HOT_QUERY_IDS_MISMATCH', detail: 'queryId list must contain each of the 9 catalog hot query IDs exactly once.' };
        }
        seen.add(item.queryId);
    }
    return { ok: true };
}

function stripNotesFields(value) {
    if (Array.isArray(value)) return value.map(stripNotesFields);
    if (!isPlainObject(value)) return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (k === 'notes') continue;
        out[k] = stripNotesFields(v);
    }
    return out;
}

function validateCompatibilityMatrix(matrix, legacyClientFloorVersion, checkMaintenanceRules) {
    if (!Array.isArray(matrix)) {
        return { ok: false, reasonCode: 'COMPATIBILITY_MATRIX_INCOMPLETE', detail: 'compatibilityMatrix must be an array of group entries.' };
    }
    const requiredGroups = cutoverCatalog.compatibilityGroups;
    const groups = matrix.map((entry) => entry?.group);
    const groupSet = new Set(groups);
    if (matrix.length !== requiredGroups.length || groupSet.size !== requiredGroups.length || !requiredGroups.every((g) => groupSet.has(g))) {
        return { ok: false, reasonCode: 'COMPATIBILITY_MATRIX_INCOMPLETE', detail: `compatibilityMatrix must freeze exactly the 5 groups ${requiredGroups.join(', ')} once each.` };
    }
    for (const entry of matrix) {
        const minV = parseReleaseVersion(entry.minSupportedVersion);
        const maxV = parseReleaseVersion(entry.maxTestedVersion);
        if (!minV || !maxV || minV.kind !== maxV.kind || compareReleaseVersions(entry.minSupportedVersion, entry.maxTestedVersion) > 0) {
            return { ok: false, reasonCode: 'COMPATIBILITY_MATRIX_INCOMPLETE', detail: `Entry ${entry.group} must have valid minSupportedVersion <= maxTestedVersion of the same format.` };
        }
    }
    if (!checkMaintenanceRules) return { ok: true };

    if (!parseReleaseVersion(legacyClientFloorVersion)) {
        return { ok: false, reasonCode: 'LEGACY_CLIENT_FLOOR_INVALID', detail: 'legacyClientFloorVersion must be a valid version string.' };
    }
    for (const entry of matrix) {
        if (entry.supportsMaintenanceMode !== true) {
            return { ok: false, reasonCode: 'LEGACY_CLIENT_MAINTENANCE_UNSUPPORTED', detail: `Group ${entry.group} does not declare supportsMaintenanceMode=true for legacy clients.` };
        }
        const minV = parseReleaseVersion(entry.minSupportedVersion);
        const floorV = parseReleaseVersion(legacyClientFloorVersion);
        if (minV.kind !== floorV.kind || compareReleaseVersions(entry.minSupportedVersion, legacyClientFloorVersion) > 0) {
            return { ok: false, reasonCode: 'LEGACY_CLIENT_FLOOR_UNSUPPORTED', detail: `Group ${entry.group} minSupportedVersion ${entry.minSupportedVersion} is newer than (or incomparable with) legacyClientFloorVersion ${legacyClientFloorVersion}.` };
        }
    }
    return { ok: true };
}

// Each validator returns { ok, reasonCode, detail } on pure structure/value checks (evidenceType handled separately).
const CHECK_VALIDATORS = {
    patroni_failover_rpo_zero(dossier) {
        const e = dossier.patroniFailover;
        if (!isPlainObject(e) || !isNonEmptyString(e.method) || typeof e.durationMs !== 'number' || !Number.isFinite(e.durationMs) || e.durationMs <= 0) {
            return { ok: false, reasonCode: 'INVALID_FAILOVER_EVIDENCE', detail: 'patroniFailover requires non-empty method and finite positive durationMs.' };
        }
        if (e.rpoLossBytes !== 0 || e.rpoLossMs !== 0 || e.committedTxLost !== 0) {
            return { ok: false, reasonCode: 'RPO_LOSS_DETECTED', detail: `Patroni failover must have rpoLossBytes=0, rpoLossMs=0 and committedTxLost=0 (got bytes=${e.rpoLossBytes}, ms=${e.rpoLossMs}, tx=${e.committedTxLost}).` };
        }
        return { ok: true, detail: `Patroni sync failover method=${e.method}, RPO=0 (0 bytes, 0 ms), 0 committed tx lost, duration ${e.durationMs} ms.` };
    },

    amcheck_zero_corruption(dossier) {
        const e = dossier.amcheck;
        if (!isPlainObject(e) || e.tool !== 'amcheck' || !Number.isInteger(e.indexesChecked) || e.indexesChecked <= 0 || typeof e.corruptionErrors !== 'number') {
            return { ok: false, reasonCode: 'INVALID_AMCHECK_EVIDENCE', detail: 'amcheck requires tool="amcheck", integer indexesChecked > 0 and numeric corruptionErrors.' };
        }
        if (e.corruptionErrors !== 0) {
            return { ok: false, reasonCode: 'AMCHECK_CORRUPTION_FOUND', detail: `amcheck reported ${e.corruptionErrors} corruption errors (must be 0).` };
        }
        return { ok: true, detail: `amcheck verified ${e.indexesChecked} indexes with 0 corruption errors.` };
    },

    explain_no_seq_scan_hot_queries(dossier) {
        const e = dossier.explainHotQueries;
        const queryResults = isPlainObject(e) ? e.queryResults : undefined;
        const idCheck = validateHotQueryIds(queryResults, cutoverCatalog.hotQueryIds);
        if (!idCheck.ok) return idCheck;
        let totalSeqScans = 0;
        for (const item of queryResults) {
            if (!item.plan || typeof item.plan !== 'object') {
                return { ok: false, reasonCode: 'INVALID_EXPLAIN_PLAN', detail: `Hot query ${item.queryId} has no EXPLAIN plan object.` };
            }
            const rootNodes = Array.isArray(item.plan) || typeof item.plan['Node Type'] === 'string' || isPlainObject(item.plan.Plan) || Array.isArray(item.plan.Plans);
            if (!rootNodes) {
                return { ok: false, reasonCode: 'INVALID_EXPLAIN_PLAN', detail: `Hot query ${item.queryId} plan is not a valid PostgreSQL EXPLAIN JSON shape.` };
            }
            totalSeqScans += countSeqScans(item.plan);
        }
        if (totalSeqScans !== 0) {
            return { ok: false, reasonCode: 'SEQ_SCAN_DETECTED', detail: `Recomputed ${totalSeqScans} Seq Scan node(s) across the 9 hot query plans (self-declared seqScanCount is ignored).` };
        }
        return { ok: true, detail: `All 9 catalog hot queries verified with recomputed countSeqScans total = 0.` };
    },

    pg_dump_restore_immutable_unaccent(dossier) {
        const e = dossier.pgDumpRestore;
        if (!isPlainObject(e) || e.pgDumpExitCode !== 0 || e.pgRestoreExitCode !== 0) {
            return { ok: false, reasonCode: 'PG_DUMP_RESTORE_FAILED', detail: `pg_dump/pg_restore exit codes must both be 0 (got ${e?.pgDumpExitCode}/${e?.pgRestoreExitCode}).` };
        }
        if (e.unaccentSearchPathSafe !== true) {
            return { ok: false, reasonCode: 'IMMUTABLE_UNACCENT_UNSAFE', detail: 'immutable_unaccent must succeed under SET search_path = (empty string) via schema-qualified public.unaccent.' };
        }
        if (!Number.isInteger(e.tombstoneSqlCount) || e.tombstoneSqlCount < 0) {
            return { ok: false, reasonCode: 'INVALID_TOMBSTONE_COUNT', detail: 'tombstoneSqlCount must be an integer >= 0.' };
        }
        return { ok: true, detail: `pg_dump/pg_restore exit 0, immutable_unaccent safe with empty search_path, tombstoneSqlCount=${e.tombstoneSqlCount}.` };
    },

    spring_rollback_compatibility(dossier) {
        const e = dossier.springRollback;
        if (!isPlainObject(e)) {
            return { ok: false, reasonCode: 'SPRING_VERSION_INVALID', detail: 'springRollback object is required.' };
        }
        const fromV = parseReleaseVersion(e.fromVersion);
        const toV = parseReleaseVersion(e.toVersion);
        if (!fromV || !toV || fromV.kind !== toV.kind || e.fromVersion === e.toVersion || fromV.canonical === toV.canonical) {
            return { ok: false, reasonCode: 'SPRING_VERSION_INVALID', detail: `fromVersion and toVersion must be valid comparable versions of different releases (got ${e.fromVersion} -> ${e.toVersion}).` };
        }
        if (!isExpectedRollbackTarget(e.toVersion, e.rollbackToVersion)) {
            return { ok: false, reasonCode: 'ROLLBACK_VERSION_MISMATCH', detail: `rollbackToVersion ${e.rollbackToVersion} must be the immediate previous release of toVersion ${e.toVersion} (v(N-1) or previous minor/patch per rule).` };
        }
        if (e.backwardCompatibleSchema !== true) {
            return { ok: false, reasonCode: 'SCHEMA_NOT_BACKWARD_COMPATIBLE', detail: 'Flyway Expand-only backwardCompatibleSchema must be true for rollback window.' };
        }
        if (e.contractTestsPassed !== true) {
            return { ok: false, reasonCode: 'CONTRACT_TESTS_FAILED', detail: 'Contract tests for v(N-1) against migrated schema must pass.' };
        }
        return { ok: true, detail: `Spring rollback ${e.toVersion} -> ${e.rollbackToVersion} verified; schema backward compatible and contract tests passed.` };
    },

    pgbackrest_pitr_and_tombstone_replay(dossier) {
        const e = dossier.pgbackrestPitr;
        const profile = cutoverCatalog.profiles[dossier.profile];
        if (!profile) {
            return { ok: false, reasonCode: 'INVALID_PROFILE', detail: `dossier.profile must be 'contest' or 'practice' (got ${dossier.profile}).` };
        }
        if (!isPlainObject(e) || e.backupTool !== 'pgBackRest') {
            return { ok: false, reasonCode: 'INVALID_BACKUP_TOOL', detail: 'pgbackrestPitr.backupTool must be "pgBackRest".' };
        }
        if (e.pitrCompleted !== true) {
            return { ok: false, reasonCode: 'PITR_NOT_COMPLETED', detail: 'PITR recovery must be completed before gate evaluation.' };
        }
        if (e.revivedDeletedRows !== 0) {
            return { ok: false, reasonCode: 'DELETED_DATA_RESURRECTED', detail: `Post-PITR Tombstone Replay must yield revivedDeletedRows=0 (got ${e.revivedDeletedRows}).` };
        }
        if (e.duplicateSettledJobs !== 0) {
            return { ok: false, reasonCode: 'DUPLICATE_SETTLED_JOBS', detail: `Replay must yield duplicateSettledJobs=0 (got ${e.duplicateSettledJobs}).` };
        }
        if (typeof e.rpoSeconds !== 'number' || !Number.isFinite(e.rpoSeconds) || e.rpoSeconds < 0 || e.rpoSeconds > profile.rpoSecondsMax) {
            return { ok: false, reasonCode: 'RPO_THRESHOLD_EXCEEDED', detail: `rpoSeconds ${e.rpoSeconds} exceeds profile ${dossier.profile} max ${profile.rpoSecondsMax}s (or is invalid).` };
        }
        if (typeof e.rtoSeconds !== 'number' || !Number.isFinite(e.rtoSeconds) || e.rtoSeconds < 0 || e.rtoSeconds > profile.rtoSecondsMax) {
            return { ok: false, reasonCode: 'RTO_THRESHOLD_EXCEEDED', detail: `rtoSeconds ${e.rtoSeconds} exceeds profile ${dossier.profile} max ${profile.rtoSecondsMax}s (or is invalid).` };
        }
        return { ok: true, detail: `pgBackRest PITR + Tombstone Replay passed on ${dossier.profile}: RPO=${e.rpoSeconds}s <= ${profile.rpoSecondsMax}s, RTO=${e.rtoSeconds}s <= ${profile.rtoSecondsMax}s, 0 revived rows, 0 duplicate settled jobs.` };
    },

    zero_mongodb_in_target_product(dossier) {
        const c = dossier.targetConfig;
        if (!isPlainObject(c)) {
            return { ok: false, reasonCode: 'TARGET_CONFIG_MISSING', detail: 'targetConfig object is required.' };
        }
        const withoutNotes = stripNotesFields(c);
        const serialized = JSON.stringify(withoutNotes);
        if (/mongodb(?:\+srv)?:\/\//i.test(serialized)) {
            return { ok: false, reasonCode: 'MONGODB_URI_IN_TARGET_CONFIG', detail: 'Serialized targetConfig (excluding notes fields) contains a mongodb:// or mongodb+srv:// URI.' };
        }
        const flagsOk = c.mongoEnabled === false && c.mongodbUriCount === 0 && c.springDataMongodbOnClasspath === false;
        const storeOk = c.runtimeDependencyTablesPresent === false
            || (Array.isArray(c.runtimeExternalStores) && c.runtimeExternalStores.length > 0 && c.runtimeExternalStores.every((s) => s === 'postgresql'));
        if (!flagsOk || !storeOk) {
            return { ok: false, reasonCode: 'MONGODB_PRESENT_IN_TARGET', detail: `Target config must have mongoEnabled=false, mongodbUriCount=0, springDataMongodbOnClasspath=false and no non-PostgreSQL runtime store (got mongoEnabled=${c.mongoEnabled}, uriCount=${c.mongodbUriCount}, classpath=${c.springDataMongodbOnClasspath}, stores=${JSON.stringify(c.runtimeExternalStores)}).` };
        }
        return { ok: true, detail: 'Target product config has 0 MongoDB flags, URIs, classpath driver and external runtime stores (PostgreSQL only).' };
    },

    write_lock_and_fencing(dossier) {
        const w = dossier.writeLock;
        if (!isPlainObject(w) || w.sourceWriteLocked !== true) {
            return { ok: false, reasonCode: 'WRITE_LOCK_DISABLED', detail: 'sourceWriteLocked must be true on the old write master before any Phase 17 step.' };
        }
        const epoch = w.fencingEpoch ?? w.writeEpoch ?? w.fencingToken;
        const previousEpoch = w.previousEpoch ?? w.previousWriteEpoch;
        if (!Number.isSafeInteger(epoch) || epoch <= 0 || !Number.isSafeInteger(previousEpoch) || epoch <= previousEpoch) {
            return { ok: false, reasonCode: 'FENCING_EPOCH_INVALID', detail: `Fencing epoch (${epoch}) must be a positive safe integer strictly greater than previousEpoch (${previousEpoch}).` };
        }
        if (!isNonEmptyString(w.writeLockOwnerRole)) {
            return { ok: false, reasonCode: 'WRITE_LOCK_OWNER_MISSING', detail: 'writeLockOwnerRole must be a non-empty role string.' };
        }
        return { ok: true, detail: `Source write lock engaged by ${w.writeLockOwnerRole}; fencing epoch ${epoch} > previous ${previousEpoch}.` };
    },

    lsn_consistency_and_client_digests(dossier, ctx) {
        const manifestReference = ctx.manifestReference; // NEVER from dossier.manifestReference
        if (manifestReference === undefined || manifestReference === null) {
            return { ok: false, reasonCode: 'MANIFEST_REFERENCE_MISSING', detail: 'Trusted external manifestReference must be supplied via options.manifestReference.' };
        }
        if (!isPlainObject(manifestReference)) {
            return { ok: false, reasonCode: 'MANIFEST_REFERENCE_INVALID', detail: 'manifestReference must be a plain object of 5 sha256 digests.' };
        }
        const requiredKeys = cutoverCatalog.requiredDigestKeys;
        for (const key of requiredKeys) {
            if (!isNonEmptyString(manifestReference[key])) {
                return { ok: false, reasonCode: 'MANIFEST_REFERENCE_INVALID', detail: `manifestReference missing trusted digest for ${key}.` };
            }
            if (!SHA256_DIGEST_RE.test(manifestReference[key])) {
                return { ok: false, reasonCode: 'MANIFEST_REFERENCE_INVALID', detail: `manifestReference digest for ${key} is not sha256:<64 lowercase hex>.` };
            }
        }

        const pinned = dossier.pinnedDigests;
        const candidate = dossier.candidateManifestDigests;
        for (const [label, table] of [['pinnedDigests', pinned], ['candidateManifestDigests', candidate]]) {
            if (!isPlainObject(table)) {
                return { ok: false, reasonCode: 'DIGEST_KEYS_INCOMPLETE', detail: `${label} object is required.` };
            }
            for (const key of requiredKeys) {
                if (!Object.hasOwn(table, key) || table[key] === undefined) {
                    return { ok: false, reasonCode: 'DIGEST_KEYS_INCOMPLETE', detail: `${label} is missing required digest key ${key}.` };
                }
                if (typeof table[key] !== 'string' || !SHA256_DIGEST_RE.test(table[key])) {
                    return { ok: false, reasonCode: 'INVALID_DIGEST_FORMAT', detail: `${label}.${key} must match sha256:<64 lowercase hex>.` };
                }
            }
        }
        for (const key of requiredKeys) {
            if (pinned[key] !== candidate[key] || pinned[key] !== manifestReference[key]) {
                return { ok: false, reasonCode: 'DIGEST_MISMATCH', detail: `Digest mismatch on ${key}: dossier pinned/candidate digests do not match each other or the trusted external manifestReference.` };
            }
        }

        const lsnBlock = isPlainObject(dossier.lsnConsistency) ? dossier.lsnConsistency : {};
        const sourceLsn = lsnBlock.sourceConsistentLsn ?? dossier.sourceConsistentLsn;
        const targetLsn = lsnBlock.targetReplayLsn ?? dossier.targetReplayLsn;
        let lsnComparison;
        try {
            lsnComparison = comparePgLsn(targetLsn, sourceLsn);
        } catch {
            return { ok: false, reasonCode: 'LSN_FORMAT_INVALID', detail: `Invalid PostgreSQL LSN format: sourceConsistentLsn=${sourceLsn}, targetReplayLsn=${targetLsn}.` };
        }
        if (lsnComparison < 0) {
            return { ok: false, reasonCode: 'TARGET_LSN_BEHIND_SOURCE', detail: `targetReplayLsn (${targetLsn}) is behind sourceConsistentLsn (${sourceLsn}).` };
        }

        const matrixCheck = validateCompatibilityMatrix(dossier.compatibilityMatrix, dossier.legacyClientFloorVersion, false);
        if (!matrixCheck.ok) return matrixCheck;

        return { ok: true, detail: `targetReplayLsn ${targetLsn} >= sourceConsistentLsn ${sourceLsn}; all 5 pinned/candidate digests match trusted manifestReference; 5-group compatibility matrix frozen.` };
    },

    legacy_client_maintenance_notice(dossier) {
        if (dossier.legacyClientMaintenanceNoticeReady !== true) {
            return { ok: false, reasonCode: 'MAINTENANCE_NOTICE_NOT_READY', detail: 'legacyClientMaintenanceNoticeReady must be true.' };
        }
        if (dossier.maintenanceStateHandledByMinClients !== true) {
            return { ok: false, reasonCode: 'MAINTENANCE_STATE_NOT_HANDLED', detail: 'maintenanceStateHandledByMinClients must be true.' };
        }
        const matrixCheck = validateCompatibilityMatrix(dossier.compatibilityMatrix, dossier.legacyClientFloorVersion, true);
        if (!matrixCheck.ok) return matrixCheck;
        return { ok: true, detail: 'Legacy clients from floor version upward are declared and verified to render maintenance state without parse crashes.' };
    },

    rollback_runbook_and_schedule(dossier) {
        if (dossier.trafficSwitchAuthorized !== false) {
            return { ok: false, reasonCode: 'LIVE_TRAFFIC_SWITCH_FORBIDDEN_IN_TC99', detail: 'trafficSwitchAuthorized must be boolean false: Phase 99 never authorizes live traffic switching.' };
        }
        if (dossier.rehearsalScope !== 'rehearsal') {
            return { ok: false, reasonCode: 'REHEARSAL_SCOPE_INVALID', detail: `rehearsalScope must be "rehearsal" (got ${dossier.rehearsalScope}).` };
        }
        if (!Array.isArray(dossier.schedule)) {
            return { ok: false, reasonCode: 'SCHEDULE_MILESTONES_MISSING', detail: 'schedule must be an array of milestone objects.' };
        }
        for (const req of cutoverCatalog.scheduleRequired) {
            const found = dossier.schedule.find((m) => isPlainObject(m) && m.milestone === req.milestone && m.atOffsetHours === req.atOffsetHours);
            if (!found) {
                return { ok: false, reasonCode: 'SCHEDULE_MILESTONES_MISSING', detail: `Schedule missing required milestone ${req.milestone} at atOffsetHours=${req.atOffsetHours}.` };
            }
        }
        if (dossier.schedule.some((m) => !isPlainObject(m) || typeof m.milestone !== 'string' || !Number.isFinite(m.atOffsetHours))) {
            return { ok: false, reasonCode: 'SCHEDULE_MILESTONE_INVALID', detail: 'Every schedule entry must have milestone string and finite atOffsetHours.' };
        }
        const link = dossier.rollbackDecisionTree;
        const rule = cutoverCatalog.rollbackLinkRule;
        if (!isPlainObject(link) || !rule.milestoneValues.includes(link.milestone) || !rule.phaseValues.includes(link.phase)) {
            return { ok: false, reasonCode: 'ROLLBACK_LINK_INVALID', detail: `rollbackDecisionTree must reference milestone M16 (milestone in ${rule.milestoneValues.join('/')}) and Phase 18 (phase in ${rule.phaseValues.join('/')}).` };
        }
        return { ok: true, detail: 'Schedule T-24h -> T0 -> T+7d complete, rollback tree linked to M16 and Phase 18, scope=rehearsal with trafficSwitchAuthorized=false.' };
    },

    separation_of_duties_and_stop_owners(dossier, ctx) {
        const roles = dossier.roles;
        if (!isPlainObject(roles)) {
            return { ok: false, reasonCode: 'SEPARATION_OF_DUTIES_VIOLATION', detail: 'roles object is required.' };
        }
        const three = [roles.commandRole, roles.counterVerifyRole, roles.reopenWriteRole];
        if (!three.every(isNonEmptyString) || new Set(three).size !== 3) {
            return { ok: false, reasonCode: 'SEPARATION_OF_DUTIES_VIOLATION', detail: 'commandRole (stop/fence commander), counterVerifyRole (independent verifier) and reopenWriteRole (write reopen owner) must be 3 non-empty pairwise-distinct roles.' };
        }
        if (dossier.independentHumanSignoffPresent !== true) {
            return { ok: false, reasonCode: 'INDEPENDENT_SIGNOFF_MISSING', detail: 'independentHumanSignoffPresent must be true.' };
        }
        if (ctx.mode === 'production' && !isNonEmptyString(dossier.signoffEvidenceRef)) {
            return { ok: false, reasonCode: 'INDEPENDENT_SIGNOFF_MISSING', detail: 'Production mode requires non-empty signoffEvidenceRef from the independent human reviewer.' };
        }
        if (!Array.isArray(dossier.stopConditions) || dossier.stopConditions.length === 0) {
            return { ok: false, reasonCode: 'STOP_CONDITIONS_INVALID', detail: 'stopConditions must be a non-empty array.' };
        }
        for (const item of dossier.stopConditions) {
            if (!isPlainObject(item) || !isNonEmptyString(item.condition) || !isNonEmptyString(item.ownerRole)) {
                return { ok: false, reasonCode: 'STOP_CONDITIONS_INVALID', detail: 'Each stopCondition must have non-empty condition and ownerRole.' };
            }
            if (!cutoverCatalog.allowedOwnerRoles.includes(item.ownerRole)) {
                return { ok: false, reasonCode: 'STOP_CONDITIONS_INVALID', detail: `stopCondition ownerRole ${item.ownerRole} is not in catalog allowedOwnerRoles.` };
            }
        }
        return { ok: true, detail: `Three distinct roles separated (${three.join(' / ')}), independent signoff recorded and ${dossier.stopConditions.length} stop conditions owned.` };
    },
};

/**
 * Evaluate all 12 Go/No-Go checks. Pure and fail-closed.
 * options: { mode: 'production' | 'synthetic-rehearsal' (default 'production'), manifestReference }
 */
export function evaluateCutoverRehearsal(dossier, options = {}) {
    const mode = options.mode ?? cutoverCatalog.modes.default;
    const effectiveMode = mode === 'synthetic-rehearsal' ? 'synthetic-rehearsal' : 'production';
    const safeDossier = isPlainObject(dossier) ? dossier : {};
    const ctx = { mode: effectiveMode, manifestReference: options.manifestReference };

    const checklist = CATALOG_CHECKS.map((meta) => {
        const validator = CHECK_VALIDATORS[meta.id];
        let structural;
        try {
            structural = validator(safeDossier, ctx);
        } catch (err) {
            structural = { ok: false, reasonCode: 'CHECK_EVALUATION_ERROR', detail: `Check threw during validation: ${err instanceof Error ? err.name : 'Error'}` };
        }

        let evidenceType = null;
        if (meta.requiresMeasuredEvidence) {
            const holderById = {
                patroni_failover_rpo_zero: safeDossier.patroniFailover,
                amcheck_zero_corruption: safeDossier.amcheck,
                explain_no_seq_scan_hot_queries: safeDossier.explainHotQueries,
                pg_dump_restore_immutable_unaccent: safeDossier.pgDumpRestore,
                spring_rollback_compatibility: safeDossier.springRollback,
                pgbackrest_pitr_and_tombstone_replay: safeDossier.pgbackrestPitr,
                write_lock_and_fencing: safeDossier.writeLock,
                lsn_consistency_and_client_digests: safeDossier.lsnConsistency,
            };
            evidenceType = holderById[meta.id] && typeof holderById[meta.id].evidenceType === 'string'
                ? holderById[meta.id].evidenceType
                : null;

            if (evidenceType !== 'measured' && evidenceType !== 'synthetic') {
                return {
                    id: meta.id,
                    title: meta.title,
                    ownerRole: meta.ownerRole,
                    requiresMeasuredEvidence: true,
                    evidenceType,
                    status: 'FAIL',
                    passed: false,
                    reasonCode: 'INVALID_EVIDENCE_TYPE',
                    detail: `${meta.id} requires evidenceType 'measured' or 'synthetic' (got ${evidenceType}). ${structural.detail ?? ''}`,
                    structuralReasonCode: structural.ok ? null : structural.reasonCode,
                };
            }
            if (effectiveMode === 'production' && evidenceType !== 'measured') {
                return {
                    id: meta.id,
                    title: meta.title,
                    ownerRole: meta.ownerRole,
                    requiresMeasuredEvidence: true,
                    evidenceType,
                    status: 'NOT_RUN',
                    passed: false,
                    reasonCode: 'MISSING_LIVE_EVIDENCE',
                    detail: `${meta.id} has evidenceType='${evidenceType}', not 'measured' live infrastructure evidence. Live check is NOT_RUN in production mode. Structural check: ${structural.detail ?? ''}`,
                    structuralReasonCode: structural.ok ? null : structural.reasonCode,
                };
            }
        }

        return {
            id: meta.id,
            title: meta.title,
            ownerRole: meta.ownerRole,
            requiresMeasuredEvidence: Boolean(meta.requiresMeasuredEvidence),
            evidenceType,
            status: structural.ok ? 'PASS' : 'FAIL',
            passed: structural.ok,
            reasonCode: structural.ok ? null : structural.reasonCode,
            detail: structural.detail,
        };
    });

    const failedEntries = checklist.filter((entry) => !entry.passed);
    const notRunEntries = checklist.filter((entry) => entry.status === 'NOT_RUN');
    const failedChecks = failedEntries.map((e) => ({ id: e.id, reasonCode: e.reasonCode, detail: e.detail }));
    const notRunChecks = notRunEntries.map((e) => ({ id: e.id, reasonCode: e.reasonCode, detail: e.detail }));
    const go = failedChecks.length === 0;
    const roles = isPlainObject(safeDossier.roles) ? safeDossier.roles : {};

    return {
        decision: go ? 'GO_FOR_REHEARSAL' : 'NO_GO',
        go,
        mode: effectiveMode,
        failedChecks,
        notRunChecks,
        checklist,
        evaluatedAtLogical: safeDossier.context?.evaluatedAtLogical ?? null,
        ownerSummary: {
            commandRole: roles.commandRole ?? null,
            counterVerifyRole: roles.counterVerifyRole ?? null,
            reopenWriteRole: roles.reopenWriteRole ?? null,
            failedOwners: [...new Set(failedEntries.map((e) => e.ownerRole))],
            failedCheckCount: failedChecks.length,
            notRunCheckCount: notRunChecks.length,
        },
    };
}

export class CutoverGateRefusalError extends Error {
    constructor(result) {
        super(`Cutover rehearsal refused: NO_GO (${result.failedChecks.length} failed check(s): ${result.failedChecks.map((c) => `${c.id}:${c.reasonCode}`).join(', ')})`);
        this.name = 'CutoverGateRefusalError';
        this.code = 'CUTOVER_REHEARSAL_NO_GO';
        this.decision = result.decision;
        this.mode = result.mode;
        this.failedChecks = result.failedChecks;
        this.notRunChecks = result.notRunChecks;
    }
}

/**
 * Run a rehearsal step plan only if the 12-item gate passes.
 * On NO_GO throws CutoverGateRefusalError BEFORE touching steps[0] (executedSteps stays length 0).
 * Synchronous steps only; runs them sequentially in array order and returns results.
 */
export function runRehearsalPlan({ dossier, manifestReference, mode = 'production', steps } = {}) {
    const gateResult = evaluateCutoverRehearsal(dossier, { mode, manifestReference });
    if (gateResult.decision !== 'GO_FOR_REHEARSAL') {
        throw new CutoverGateRefusalError(gateResult);
    }
    if (!Array.isArray(steps) || steps.some((fn) => typeof fn !== 'function')) {
        throw new TypeError('steps must be an array of synchronous functions');
    }
    const results = [];
    for (let index = 0; index < steps.length; index += 1) {
        results.push(steps[index]({ stepIndex: index, gateResult }));
    }
    return {
        decision: gateResult.decision,
        executedCount: steps.length,
        results,
        gateResult,
    };
}

function syntheticHotQueryPlans() {
    const tables = [
        'submission.records',
        'submission.records',
        'submission.record_payloads',
        'leaderboard.contest_standings',
        'submission.records',
        'game.runs',
        'judging.tasks',
        'leaderboard.contest_standings',
        'submission.outbox_events',
    ];
    return cutoverCatalog.hotQueryIds.map((queryId, index) => {
        const relation = tables[index];
        const plan = index % 3 === 0
            ? [{ Plan: { 'Node Type': 'Index Scan', 'Relation Name': relation, 'Index Name': `${relation.replace('.', '_')}_hot_idx` } }]
            : index % 3 === 1
                ? [{ Plan: {
                    'Node Type': 'Bitmap Heap Scan',
                    'Relation Name': relation,
                    Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': `${relation.replace('.', '_')}_hot_idx` }],
                } }]
                : [{ Plan: {
                    'Node Type': 'Nested Loop',
                    Plans: [
                        { 'Node Type': 'Index Scan', 'Relation Name': relation, 'Index Name': `${relation.replace('.', '_')}_pk` },
                        { 'Node Type': 'Hash Join', Plans: [
                            { 'Node Type': 'Hash', Plans: [{ 'Node Type': 'Bitmap Heap Scan', 'Relation Name': 'identity.users', Plans: [{ 'Node Type': 'Bitmap Index Scan', 'Index Name': 'identity_users_pk' }] }] },
                            { 'Node Type': 'Index Scan', 'Relation Name': 'catalog.problems', 'Index Name': 'catalog_problems_pk' },
                        ] },
                    ],
                } }];
        return { queryId, plan, seqScanCount: 0 };
    });
}

/** Pure fixture factory returning a valid `synthetic-fixture` dossier for `synthetic-rehearsal` mode. */
export function buildSyntheticManifestReference() {
    const out = {};
    for (const key of cutoverCatalog.requiredDigestKeys) {
        out[key] = sha256Digest(`tc99-synthetic-manifest-reference:${key}`);
    }
    return out;
}

export function buildSyntheticCutoverDossier() {
    const digests = buildSyntheticManifestReference();
    return {
        evidenceLabel: cutoverCatalog.evidenceLabel,
        context: { evaluatedAtLogical: 'logical:tc99:synthetic-rehearsal:0001' },
        profile: 'practice',
        patroniFailover: {
            evidenceType: 'synthetic',
            rpoLossBytes: 0,
            rpoLossMs: 0,
            committedTxLost: 0,
            method: 'synthetic-model-of-patroni-sync-kill-9-failover',
            durationMs: 18500,
        },
        amcheck: {
            evidenceType: 'synthetic',
            tool: 'amcheck',
            indexesChecked: 142,
            corruptionErrors: 0,
        },
        explainHotQueries: {
            evidenceType: 'synthetic',
            queryResults: syntheticHotQueryPlans(),
        },
        pgDumpRestore: {
            evidenceType: 'synthetic',
            pgDumpExitCode: 0,
            pgRestoreExitCode: 0,
            unaccentSearchPathSafe: true,
            tombstoneSqlCount: 12,
        },
        springRollback: {
            evidenceType: 'synthetic',
            fromVersion: 'v13',
            toVersion: 'v14',
            rollbackToVersion: 'v13',
            backwardCompatibleSchema: true,
            contractTestsPassed: true,
        },
        pgbackrestPitr: {
            evidenceType: 'synthetic',
            backupTool: 'pgBackRest',
            pitrCompleted: true,
            revivedDeletedRows: 0,
            duplicateSettledJobs: 0,
            rpoSeconds: 60,
            rtoSeconds: 900,
        },
        targetConfig: {
            mongoEnabled: false,
            mongodbUriCount: 0,
            springDataMongodbOnClasspath: false,
            runtimeDependencyTablesPresent: false,
            runtimeExternalStores: ['postgresql'],
            notes: 'Historical note only: legacy Node prototype used mongodb://localhost:27017/codenavi before cutover (excluded from live config check).',
        },
        writeLock: {
            evidenceType: 'synthetic',
            sourceWriteLocked: true,
            writeEpoch: 42,
            previousWriteEpoch: 41,
            writeLockOwnerRole: 'write-gate-owner',
        },
        lsnConsistency: {
            evidenceType: 'synthetic',
            sourceConsistentLsn: '0/16B6A50',
            targetReplayLsn: '0/16B6A51',
        },
        pinnedDigests: { ...digests },
        candidateManifestDigests: { ...digests },
        compatibilityMatrix: cutoverCatalog.compatibilityGroups.map((group) => ({
            group,
            minSupportedVersion: '1.4.0',
            maxTestedVersion: '1.6.0',
            supportsMaintenanceMode: true,
        })),
        legacyClientFloorVersion: '1.4.0',
        legacyClientMaintenanceNoticeReady: true,
        maintenanceStateHandledByMinClients: true,
        schedule: [
            { milestone: 'T-24h', atOffsetHours: -24, activity: 'Freeze candidate digests and announce rehearsal window' },
            { milestone: 'T-1h', atOffsetHours: -1, activity: 'Re-verify backups and fencing rehearsal scripts' },
            { milestone: 'T0', atOffsetHours: 0, activity: 'Begin isolated rehearsal (never live traffic)' },
            { milestone: 'T+1h', atOffsetHours: 1, activity: 'Independent amcheck/EXPLAIN/D6 verification' },
            { milestone: 'T+7d', atOffsetHours: 168, activity: 'Close rehearsal observation and review dossier' },
        ],
        rollbackDecisionTree: {
            milestone: 'M16',
            phase: '18',
            summary: 'Fence writes -> verify epoch -> rollback Spring vN to v(N-1) on same PG 17 HA (never MongoDB); PITR+Tombstone Replay on corruption; M16 two-client check before reopening writes by reopenWriteRole.',
        },
        rehearsalScope: 'rehearsal',
        trafficSwitchAuthorized: false,
        roles: {
            commandRole: 'release-commander',
            counterVerifyRole: 'independent-verifier',
            reopenWriteRole: 'write-gate-owner',
        },
        independentHumanSignoffPresent: true,
        signoffEvidenceRef: 'synthetic-fixture-signoff://phase99/offline-model',
        stopConditions: [
            { condition: 'Any write attempted while sourceWriteLocked is false or fencing epoch regresses', ownerRole: 'release-commander' },
            { condition: 'amcheck reports >0 corruption or D6 mismatch != 0', ownerRole: 'independent-verifier' },
            { condition: 'Any mongodb:// URI, Mongo driver or non-PostgreSQL runtime store detected in target', ownerRole: 'security-owner' },
            { condition: 'rpoSeconds or rtoSeconds exceeds selected profile threshold', ownerRole: 'dba-owner' },
        ],
    };
}

/**
 * Build a dossier describing what can actually be observed in this repository today from plain facts
 * supplied by the caller (this module never reads fs itself). Live HA/PITR/amcheck/EXPLAIN/write-lock/LSN
 * evidence is explicitly marked `evidenceType: 'synthetic'` placeholder (NOT measured on real infra),
 * and current runtime facts (Node + MongoDB compose service, unfrozen legacy client maintenance matrix,
 * no independent human signoff) are carried structurally so `production` mode returns NO_GO fail-closed.
 */
export function buildCurrentRepoObservationDossier(facts = {}) {
    const composeText = typeof facts.composeText === 'string' ? facts.composeText : '';
    const composeHasMongo = /^\s{2,}mongo:\s*$/m.test(composeText) || /\bmongo:\s*\n/m.test(composeText);
    const composeHasPatroni = /\bpatroni\b/i.test(composeText);
    const composeHasPgbackrest = /\bpgbackrest\b/i.test(composeText);
    const digests = isPlainObject(facts.manifestDigests) ? { ...facts.manifestDigests } : buildSyntheticManifestReference();

    const dossier = buildSyntheticCutoverDossier();
    dossier.evidenceLabel = 'synthetic-fixture-repo-observation';
    dossier.context = {
        evaluatedAtLogical: 'logical:tc99:current-repo-observation',
        observedRepoFacts: {
            composeHasMongo,
            composeHasPatroni,
            composeHasPgbackrest,
            nodeVersion: typeof facts.nodeVersion === 'string' ? facts.nodeVersion : null,
            note: 'Read from tracked compose.yaml/package.json/observability files; apps/server is not inspected or touched and no live PostgreSQL 17 HA drill ran.',
        },
    };

    // Synthetic placeholder values on live-only blocks: in production mode these yield MISSING_LIVE_EVIDENCE (NOT_RUN).
    for (const key of ['patroniFailover', 'amcheck', 'explainHotQueries', 'pgDumpRestore', 'springRollback', 'pgbackrestPitr', 'writeLock', 'lsnConsistency']) {
        dossier[key].evidenceType = 'synthetic';
    }

    // Current product runtime in compose is Node + MongoDB, not a cutover target product with Mongo removed.
    dossier.targetConfig = {
        mongoEnabled: composeHasMongo,
        mongodbUriCount: composeHasMongo ? 1 : 0,
        springDataMongodbOnClasspath: false,
        runtimeDependencyTablesPresent: true,
        runtimeExternalStores: composeHasMongo ? ['mongodb', 'postgresql'] : ['postgresql'],
        notes: 'Current compose.yaml runtime observation: Node API still depends on MongoDB service; this is not an approved 0%-MongoDB target configuration.',
    };

    dossier.legacyClientMaintenanceNoticeReady = false;
    dossier.maintenanceStateHandledByMinClients = false;
    dossier.compatibilityMatrix = cutoverCatalog.compatibilityGroups.map((group) => ({
        group,
        minSupportedVersion: '1.4.0',
        maxTestedVersion: '1.6.0',
        supportsMaintenanceMode: group === 'web', // Android/Spring legacy maintenance handling not verified/frozen.
    }));

    dossier.independentHumanSignoffPresent = false;
    dossier.signoffEvidenceRef = null;

    return deepClone(dossier);
}
