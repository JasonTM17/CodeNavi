/**
 * TC-23 (Phase 23 data ownership & S5 erasure) — REFERENCE / TOOLING PROTOTYPE.
 *
 * Self-contained test reference implementation on synthetic data. It is NOT
 * wired into the production submission/erasure data path. It models:
 *   - HMAC-SHA256 domain-separated subject hashing (`subjectHash`) so the
 *     erasure ledger never stores plaintext uid or a rainbow-tableable bare hash.
 *   - Append-only erasure tombstones persisted in an INDEPENDENT Mongo database
 *     (`codenavi_erasure_ledger_*`) that restoring the main business DB never wipes.
 *   - S5 source erasure semantics: redact `code` / custom-input / run-output from
 *     `records`, `record.histories` and drop `pendingRecord` from
 *     `codenavi.operations`, while keeping verdict/score/lifecycle metadata so D6
 *     leaderboard and contest standings replay stay intact, and keeping
 *     `codenavi.audit` event metadata untouched (no source code in audit).
 *   - Idempotent tombstone application and fail-closed post-restore replay gate:
 *     reads stay closed until snapshot restore + full tombstone replay + canary
 *     verification finish.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { BSON, ObjectId } from 'mongodb';

const EJSON = BSON.EJSON;

export const TOMBSTONE_COLLECTION = 'erasure_tombstones';
export const SESSION_REVOCATION_COLLECTION = 'session_revocation_watermarks';
export const TOMBSTONE_SCHEMA_VERSION = 1;
export const SCOPE_SUBMISSION_SOURCE = 'submission-source';

const SUPPORTED_SCOPES = new Set([SCOPE_SUBMISSION_SOURCE]);
const HEX24 = /^[0-9a-f]{24}$/i;
const HEX64 = /^[0-9a-f]{64}$/;

export interface ErasureTombstone {
    _id?: string;
    tombstoneId: string;
    subjectHash: string;
    keyId: string;
    domainId: string;
    erasedAt: string;
    scope: string;
    recordIds?: string[];
    schemaVersion: number;
}

export interface ReadGate {
    open: boolean;
    state: string;
    reason: string;
    isOpen: () => boolean;
}

function codedError(code: string, message: string): Error & { code?: string } {
    const err = new Error(`${code}: ${message}`) as Error & { code?: string };
    err.code = code;
    return err;
}

function resolveDb(targetDbOrStore: any): any {
    if (!targetDbOrStore) throw codedError('ERASURE_TARGET_INVALID', 'targetDbOrStore is required');
    if (typeof targetDbOrStore.listCollections === 'function' && targetDbOrStore.databaseName) return targetDbOrStore;
    if (targetDbOrStore.db && typeof targetDbOrStore.db.listCollections === 'function') return targetDbOrStore.db;
    throw codedError('ERASURE_TARGET_INVALID', 'expected a Mongo Db or MongoStore-like object with .db');
}

function resolveLedgerCollection(ledgerDbOrCollection: any): { collection: any; databaseName: string | null } {
    if (!ledgerDbOrCollection) throw codedError('ERASURE_LEDGER_INVALID', 'ledger database is required');
    if (typeof ledgerDbOrCollection.databaseName === 'string' && typeof ledgerDbOrCollection.collection === 'function') {
        return {
            collection: ledgerDbOrCollection.collection(TOMBSTONE_COLLECTION),
            databaseName: ledgerDbOrCollection.databaseName,
        };
    }
    if (typeof ledgerDbOrCollection.collectionName === 'string' && typeof ledgerDbOrCollection.insertOne === 'function') {
        return {
            collection: ledgerDbOrCollection,
            databaseName: ledgerDbOrCollection.db?.databaseName ?? null,
        };
    }
    throw codedError('ERASURE_LEDGER_INVALID', 'expected a ledger Db or erasure_tombstones Collection');
}

/** Canonical domain-separated payload hashed with HMAC-SHA256 under the erasure key. */
export function canonicalSubjectString(domainId: string, uid: number | string): string {
    if (typeof domainId !== 'string' || !domainId) throw codedError('ERASURE_SUBJECT_INVALID', 'domainId required');
    if (uid === undefined || uid === null || String(uid) === '') {
        throw codedError('ERASURE_SUBJECT_INVALID', 'uid required');
    }
    return `codenavi:erasure-subject:v1|${domainId}|${String(uid)}`;
}

/** Keyed HMAC-SHA256 hex; key separation makes uid hashes non-rainbow-tableable. */
export function computeSubjectHash(hmacKey: string | Buffer, domainId: string, uid: number | string): string {
    if (!hmacKey || (typeof hmacKey !== 'string' && !Buffer.isBuffer(hmacKey))) {
        throw codedError('ERASURE_KEY_INVALID', 'non-empty HMAC key required');
    }
    return createHmac('sha256', hmacKey).update(canonicalSubjectString(domainId, uid)).digest('hex');
}

export function createReadGate(initialOpen = false, reason = 'initialized'): ReadGate {
    const gate = {
        open: initialOpen,
        state: initialOpen ? 'open' : 'closed',
        reason,
        isOpen: () => gate.open,
    };
    return gate;
}

export function validateTombstone(input: any): asserts input is ErasureTombstone {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'tombstone must be an object');
    }
    if (typeof input.tombstoneId !== 'string' || !input.tombstoneId || input.tombstoneId.length > 128) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'tombstoneId must be a non-empty string (<=128 chars)');
    }
    if (typeof input.subjectHash !== 'string' || !HEX64.test(input.subjectHash)) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'subjectHash must be lowercase hex SHA-256 (64 hex chars)');
    }
    if (typeof input.domainId !== 'string' || !input.domainId || input.domainId.length > 64) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'domainId required');
    }
    if (typeof input.erasedAt !== 'string' || Number.isNaN(Date.parse(input.erasedAt))) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'erasedAt must be an ISO-8601 timestamp');
    }
    if (new Date(input.erasedAt).toISOString() !== input.erasedAt) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'erasedAt must be canonical UTC ISO-8601 (millisecond precision)');
    }
    if (typeof input.scope !== 'string' || !SUPPORTED_SCOPES.has(input.scope)) {
        throw codedError(
            'ERASURE_TOMBSTONE_SCOPE_UNSUPPORTED',
            `unsupported scope ${String(input.scope)} — refusing to skip an unknown erasure scope silently`,
        );
    }
    if (input.keyId !== undefined && (typeof input.keyId !== 'string' || !input.keyId)) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', 'keyId must be a non-empty string when present');
    }
    if (input.recordIds !== undefined) {
        if (!Array.isArray(input.recordIds)) {
            throw codedError('ERASURE_TOMBSTONE_INVALID', 'recordIds must be an array of ObjectId hex strings');
        }
        for (const rid of input.recordIds) {
            if (typeof rid !== 'string' || !HEX24.test(rid)) {
                throw codedError('ERASURE_TOMBSTONE_INVALID', `recordIds entry is not a 24-hex ObjectId: ${String(rid)}`);
            }
        }
    }
    if (input.schemaVersion !== TOMBSTONE_SCHEMA_VERSION) {
        throw codedError('ERASURE_TOMBSTONE_INVALID', `schemaVersion must be ${TOMBSTONE_SCHEMA_VERSION}`);
    }
}

function normalizeTombstone(input: any): ErasureTombstone {
    const tombstoneId = input.tombstoneId || randomUUID();
    const erasedAt = input.erasedAt === undefined ? new Date().toISOString() : new Date(input.erasedAt).toISOString();
    const doc: ErasureTombstone = {
        _id: tombstoneId,
        tombstoneId,
        subjectHash: String(input.subjectHash).toLowerCase(),
        keyId: input.keyId || 'erasure-key-1',
        domainId: input.domainId,
        erasedAt,
        scope: input.scope,
        ...(input.recordIds !== undefined ? { recordIds: [...new Set(input.recordIds)].sort() } : {}),
        schemaVersion: input.schemaVersion ?? TOMBSTONE_SCHEMA_VERSION,
    };
    validateTombstone(doc);
    return doc;
}

/** Stable JSON with sorted object keys, explicit Date/ObjectId/Binary tags. */
export function canonicalJson(value: any): string {
    const encode = (v: any): any => {
        if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') return v;
        if (v instanceof Date) return { $date: v.toISOString() };
        if (Buffer.isBuffer(v)) return { $binaryHex: v.toString('hex') };
        if (v && typeof v.toHexString === 'function' && (v._bsontype === 'ObjectId' || v._bsontype === 'ObjectID')) {
            return { $oid: v.toHexString() };
        }
        if (v && v._bsontype === 'Binary' && typeof v.value === 'function') {
            const buf = Buffer.from(v.value());
            return { $binaryHex: buf.toString('hex') };
        }
        if (Array.isArray(v)) return v.map(encode);
        if (typeof v === 'object') {
            const out: Record<string, any> = {};
            for (const key of Object.keys(v).sort()) {
                const val = v[key];
                if (val !== undefined) out[key] = encode(val);
            }
            return out;
        }
        return String(v);
    };
    return JSON.stringify(encode(value));
}

export async function ensureTombstoneLedger(ledgerDb: any): Promise<void> {
    if (!ledgerDb || typeof ledgerDb.collection !== 'function') {
        throw codedError('ERASURE_LEDGER_INVALID', 'ledgerDb must be a Mongo Db');
    }
    const coll = ledgerDb.collection(TOMBSTONE_COLLECTION);
    await coll.createIndex({ tombstoneId: 1 }, { unique: true, name: 'tombstoneId_unique' });
    await coll.createIndex({ domainId: 1, erasedAt: 1 }, { name: 'domainId_1_erasedAt_1' });
    const revColl = ledgerDb.collection(SESSION_REVOCATION_COLLECTION);
    await revColl.createIndex({ watermarkId: 1 }, { unique: true, name: 'watermarkId_unique' });
    await revColl.createIndex({ domainId: 1, revokedAt: 1 }, { name: 'domainId_1_revokedAt_1' });
}

export interface SessionRevocationWatermark {
    _id?: string;
    watermarkId: string;
    subjectHash: string;
    keyId: string;
    domainId: string;
    revokedAt: string;
    schemaVersion: number;
}

/**
 * Append a domain-separated, HMAC-hashed session revocation watermark to the
 * independent ledger DB (never stores raw uid or raw sid). Replayed on restore
 * BEFORE opening the read gate so pre-revocation snapshots cannot resurrect
 * revoked sessions.
 */
export async function recordSessionRevocationWatermark(
    ledgerDb: any,
    input: {
        domainId: string;
        uid: number | string;
        hmacKey: string | Buffer;
        keyId?: string;
        revokedAt?: Date | string;
        watermarkId?: string;
    },
    options: { journal?: boolean } = {},
): Promise<SessionRevocationWatermark> {
    if (!ledgerDb || typeof ledgerDb.collection !== 'function') {
        throw codedError('ERASURE_LEDGER_INVALID', 'ledgerDb must be a Mongo Db');
    }
    const watermarkId = input.watermarkId || randomUUID();
    const keyId = input.keyId || 'erasure-key-1';
    const revokedAtDate = input.revokedAt === undefined ? new Date() : new Date(input.revokedAt);
    if (!Number.isFinite(revokedAtDate.getTime())) {
        throw codedError('REVOCATION_WATERMARK_INVALID', 'revokedAt must be a valid timestamp');
    }
    const subjectHash = computeSubjectHash(input.hmacKey, input.domainId, input.uid);
    const doc: SessionRevocationWatermark = {
        _id: watermarkId,
        watermarkId,
        subjectHash,
        keyId,
        domainId: input.domainId,
        revokedAt: revokedAtDate.toISOString(),
        schemaVersion: TOMBSTONE_SCHEMA_VERSION,
    };
    const revColl = ledgerDb.collection(SESSION_REVOCATION_COLLECTION);
    try {
        await revColl.insertOne({ ...doc }, options.journal === false ? {} : { writeConcern: { w: 1, j: true } });
        return doc;
    } catch (error: any) {
        if (error?.code !== 11000) throw error;
        const existing = await revColl.findOne({ _id: doc._id });
        if (!existing) throw error;
        const { _id: _ie, ...existingRest } = existing;
        const { _id: _id, ...docRest } = doc;
        if (canonicalJson(existingRest) !== canonicalJson(docRest)) {
            throw codedError('REVOCATION_WATERMARK_CONFLICT', `watermarkId ${doc.watermarkId} reused with different payload`);
        }
        return { ...existing } as SessionRevocationWatermark;
    }
}

/**
 * Replays independent session revocation watermarks against `codenavi.auth.sessions`.
 * Deletes any session belonging to `(domainId, subjectHash)` created at or before
 * `revokedAt` so snapshot restores cannot resurrect revoked sessions, while
 * preserving newer post-revocation sessions and other users/domains.
 */
export async function applySessionRevocations(
    targetDbOrStore: any,
    watermarks: any[],
    options: { hmacKey?: string | Buffer; hmacKeysByKeyId?: Record<string, string | Buffer> } = {},
) {
    if (!Array.isArray(watermarks)) {
        throw codedError('REVOCATION_WATERMARK_INVALID', 'watermarks must be an array');
    }
    const db = resolveDb(targetDbOrStore);
    const sessionsCol = db.collection('codenavi.auth.sessions');
    const ordered = [...watermarks].sort(
        (a, b) => String(a.revokedAt).localeCompare(String(b.revokedAt)) || String(a.watermarkId).localeCompare(String(b.watermarkId)),
    );
    let watermarksApplied = 0;
    let sessionsRevoked = 0;
    for (const w of ordered) {
        const key = options.hmacKeysByKeyId?.[w.keyId] ?? options.hmacKey;
        if (!key) {
            throw codedError('ERASURE_KEY_NOT_FOUND', `no HMAC key available for keyId=${String(w.keyId)}`);
        }
        const revokedAtMs = Date.parse(w.revokedAt);
        if (!Number.isFinite(revokedAtMs)) {
            throw codedError('REVOCATION_WATERMARK_INVALID', `invalid revokedAt=${String(w.revokedAt)}`);
        }
        const domainSessions = await sessionsCol.find({ domainId: w.domainId }).toArray();
        for (const sess of domainSessions) {
            if (typeof sess.uid !== 'number') continue;
            if (computeSubjectHash(key, w.domainId, sess.uid) !== w.subjectHash) continue;
            const createdMs = new Date(sess.createdAt).getTime();
            if (!Number.isFinite(createdMs) || createdMs > revokedAtMs) continue;
            const res = await sessionsCol.deleteOne({ _id: sess._id, domainId: w.domainId });
            sessionsRevoked += res.deletedCount ?? 0;
        }
        watermarksApplied += 1;
    }
    return { watermarksApplied, sessionsRevoked };
}

/**
 * Append a tombstone to the independent ledger. Append-only: never updates or
 * deletes an existing tombstone. Duplicate tombstoneId with identical canonical
 * payload is idempotent; same tombstoneId with different payload fails closed.
 */
export async function recordTombstone(
    ledgerDbOrCollection: any,
    input: Partial<ErasureTombstone> & { subjectHash: string; domainId: string; scope: string },
    options: { journal?: boolean } = {},
): Promise<ErasureTombstone> {
    const doc = normalizeTombstone(input);
    const { collection } = resolveLedgerCollection(ledgerDbOrCollection);
    try {
        await collection.insertOne({ ...doc }, options.journal === false ? {} : { writeConcern: { w: 1, j: true } });
        return doc;
    } catch (error: any) {
        if (error?.code !== 11000) throw error;
        const existing = await collection.findOne({ _id: doc._id });
        if (!existing) throw error;
        const { _id: _ignoredExisting, ...existingRest } = existing;
        const { _id: _ignoredDoc, ...docRest } = doc;
        if (canonicalJson(existingRest) !== canonicalJson(docRest)) {
            throw codedError('ERASURE_TOMBSTONE_CONFLICT', `tombstoneId ${doc.tombstoneId} reused with different payload`);
        }
        return { ...existing } as ErasureTombstone;
    }
}

function resolveHmacKey(tombstone: ErasureTombstone, options: { hmacKey?: string | Buffer; hmacKeysByKeyId?: Record<string, string | Buffer> }): string | Buffer {
    const key = options.hmacKeysByKeyId?.[tombstone.keyId] ?? options.hmacKey;
    if (!key) {
        throw codedError('ERASURE_KEY_NOT_FOUND', `no erasure HMAC key available for keyId=${tombstone.keyId}`);
    }
    return key;
}

function toObjectIds(hexIds: string[]): ObjectId[] {
    return hexIds.filter((id) => HEX24.test(id)).map((id) => new ObjectId(id));
}

async function invalidateCache(cache: any, domainId: string | null, recordIds: string[]): Promise<void> {
    if (!cache) return;
    if (typeof cache.invalidate === 'function') {
        await cache.invalidate(domainId, recordIds);
        return;
    }
    if (typeof cache.clear === 'function') await cache.clear();
}

async function clearCacheAll(cache: any): Promise<void> {
    if (!cache) return;
    if (typeof cache.clear === 'function') {
        await cache.clear();
        return;
    }
    if (typeof cache.invalidate === 'function') await cache.invalidate(null, []);
}

/**
 * Idempotently applies tombstones to a target Mongo database (main business DB).
 * Never touches the tombstone ledger DB. Never modifies `codenavi.audit` rows.
 *
 * Scope semantics for `scope === 'submission-source'`:
 *   - Domain fence: document.domainId === tombstone.domainId.
 *   - Subject fence: HMAC-SHA256(key, canonical(domainId, doc.uid)) === tombstone.subjectHash.
 *     A foreign/foreign-user recordId injected into recordIds therefore cannot match.
 *   - Record selector: when `recordIds` is present, doc's record id (records._id,
 *     record.histories.rid, operations.recordId) must be listed; when omitted,
 *     watermark selector applies. In BOTH cases doc createdAt <= tombstone.erasedAt
 *     is enforced, so an older out-of-order tombstone never redacts a post-erasure
 *     re-submission of new code.
 * Redaction writes use only deterministic values derived from the tombstone
 * (`sourceErasedAt: tombstone.erasedAt`), so re-applying is a byte-identical no-op.
 */
export async function applyTombstones(
    targetDbOrStore: any,
    tombstones: any[],
    options: { hmacKey?: string | Buffer; hmacKeysByKeyId?: Record<string, string | Buffer>; cache?: any } = {},
) {
    if (!Array.isArray(tombstones)) throw codedError('ERASURE_TOMBSTONE_INVALID', 'tombstones must be an array');
    const validated = new Map<string, ErasureTombstone>();
    for (const raw of tombstones) {
        const t = normalizeTombstone(raw);
        const prior = validated.get(t.tombstoneId);
        if (prior && canonicalJson(prior) !== canonicalJson(t)) {
            throw codedError('ERASURE_TOMBSTONE_CONFLICT', `conflicting duplicate tombstoneId ${t.tombstoneId}`);
        }
        validated.set(t.tombstoneId, t);
    }
    const ordered = [...validated.values()].sort(
        (a, b) => a.erasedAt.localeCompare(b.erasedAt) || a.tombstoneId.localeCompare(b.tombstoneId),
    );
    const db = resolveDb(targetDbOrStore);
    const recordsCol = db.collection('records');
    const historiesCol = db.collection('record.histories');
    const operationsCol = db.collection('codenavi.operations');
    const tasksCol = db.collection('tasks');

    const summary = {
        tombstonesApplied: 0,
        records: { matched: 0, modified: 0 },
        histories: { matched: 0, modified: 0 },
        operations: { matched: 0, modified: 0 },
        tasksDeleted: 0,
        affectedRecordIds: [] as string[],
        skippedForeignRecordIds: [] as string[],
        skippedPostWatermarkRecordIds: [] as string[],
    };
    const affectedAll = new Set<string>();
    const skippedForeignAll = new Set<string>();
    const skippedPostAll = new Set<string>();

    for (const t of ordered) {
        const key = resolveHmacKey(t, options);
        const erasedAtMs = Date.parse(t.erasedAt);
        const recordIdsSet = Array.isArray(t.recordIds) ? new Set(t.recordIds) : null;
        const isTargetCreatedAt = (createdAt: any) => {
            if (!createdAt) return false;
            const ms = new Date(createdAt).getTime();
            return Number.isFinite(ms) && ms <= erasedAtMs;
        };
        const belongsToSubject = (doc: any) =>
            doc &&
            doc.domainId === t.domainId &&
            typeof doc.uid === 'number' &&
            computeSubjectHash(key, t.domainId, doc.uid) === t.subjectHash;

        const domainRecords = await recordsCol.find({ domainId: t.domainId }).toArray();
        const targetRecords = domainRecords.filter(
            (doc: any) =>
                belongsToSubject(doc) &&
                (!recordIdsSet || recordIdsSet.has(String(doc._id))) &&
                isTargetCreatedAt(doc.codenavi?.createdAt),
        );

        // Audit classification of requested recordIds that were NOT redacted.
        if (recordIdsSet && recordIdsSet.size) {
            const allOids = toObjectIds([...recordIdsSet]);
            const foundByIdDocs = allOids.length ? await recordsCol.find({ _id: { $in: allOids } }).toArray() : [];
            const foundMap = new Map(foundByIdDocs.map((d: any) => [String(d._id), d]));
            for (const rid of recordIdsSet) {
                if (targetRecords.some((d: any) => String(d._id) === rid)) continue;
                const found: any = foundMap.get(rid);
                if (!found) continue; // tombstone may reference a since-hard-deleted row; replay stays idempotent
                if (found.domainId !== t.domainId || !belongsToSubject(found)) skippedForeignAll.add(rid);
                else skippedPostAll.add(rid);
            }
        }

        const targetRecordIds = [...new Set(targetRecords.map((d: any) => String(d._id)))].sort();
        const targetOidList = toObjectIds(targetRecordIds);

        for (const doc of targetRecords) {
            const res = await recordsCol.updateOne(
                { _id: doc._id, domainId: t.domainId },
                {
                    $unset: {
                        code: '',
                        'codenavi.customInput': '',
                        'codenavi.customInputDigest': '',
                        'codenavi.runOutput': '',
                    },
                    $set: { 'codenavi.sourceErased': true, 'codenavi.sourceErasedAt': t.erasedAt },
                },
            );
            summary.records.matched += res.matchedCount ?? 0;
            summary.records.modified += res.modifiedCount ?? 0;
        }

        const domainHistories = await historiesCol.find({ domainId: t.domainId }).toArray();
        for (const doc of domainHistories) {
            const ridStr = String(doc.rid);
            const ridSelected = recordIdsSet ? recordIdsSet.has(ridStr) : isTargetCreatedAt(doc.codenavi?.createdAt);
            if (!belongsToSubject(doc) || !ridSelected) continue;
            const res = await historiesCol.updateOne(
                { _id: doc._id, domainId: t.domainId },
                {
                    $unset: {
                        code: '',
                        'codenavi.customInput': '',
                        'codenavi.customInputDigest': '',
                        'codenavi.runOutput': '',
                    },
                    $set: { 'codenavi.sourceErased': true, 'codenavi.sourceErasedAt': t.erasedAt },
                },
            );
            summary.histories.matched += res.matchedCount ?? 0;
            summary.histories.modified += res.modifiedCount ?? 0;
        }

        const domainOps = await operationsCol.find({ domainId: t.domainId }).toArray();
        for (const op of domainOps) {
            const opRecordId = op.recordId !== undefined && op.recordId !== null ? String(op.recordId) : null;
            const ridSelected = recordIdsSet ? (opRecordId !== null && recordIdsSet.has(opRecordId)) : true;
            if (!belongsToSubject(op) || !ridSelected || !isTargetCreatedAt(op.createdAt)) continue;
            const res = await operationsCol.updateOne(
                { _id: op._id, domainId: t.domainId },
                { $unset: { pendingRecord: '' }, $set: { sourceErasedAt: t.erasedAt } },
            );
            summary.operations.matched += res.matchedCount ?? 0;
            summary.operations.modified += res.modifiedCount ?? 0;
        }

        if (targetOidList.length) {
            const taskRes = await tasksCol.deleteMany({
                type: 'codenavi',
                domainId: t.domainId,
                rid: { $in: targetOidList },
            });
            summary.tasksDeleted += taskRes.deletedCount ?? 0;
        }

        await invalidateCache(options.cache, t.domainId, targetRecordIds);
        for (const id of targetRecordIds) affectedAll.add(id);
        summary.tombstonesApplied += 1;
    }

    summary.affectedRecordIds = [...affectedAll].sort();
    summary.skippedForeignRecordIds = [...skippedForeignAll].sort();
    summary.skippedPostWatermarkRecordIds = [...skippedPostAll].sort();
    return summary;
}

/** Counts string occurrences of each marker across every non-system collection, with field paths. */
export async function scanCollectionsForMarkers(targetDbOrStore: any, markers: string[]) {
    const db = resolveDb(targetDbOrStore);
    const names = (await db.listCollections({}, { nameOnly: true }).toArray())
        .map((row: any) => row.name)
        .filter((n: string) => !n.startsWith('system.'))
        .sort();
    const result = {
        totalOccurrences: 0,
        byCollection: {} as Record<string, number>,
        byFieldPath: {} as Record<string, number>,
        scannedCollections: names,
    };
    for (const name of names) {
        result.byCollection[name] = 0;
        const docs = await db.collection(name).find({}).toArray();
        for (const doc of docs) {
            const stack: Array<{ value: any; path: string[] }> = [{ value: doc, path: [] }];
            while (stack.length) {
                const { value, path } = stack.pop()!;
                if (typeof value === 'string') {
                    for (const marker of markers) {
                        if (!marker) continue;
                        const hits = value.split(marker).length - 1;
                        if (hits > 0) {
                            const cleanPath = path.filter((p) => p !== '[]' && !/^\d+$/.test(p)).join('.');
                            result.totalOccurrences += hits;
                            result.byCollection[name] += hits;
                            result.byFieldPath[cleanPath] = (result.byFieldPath[cleanPath] || 0) + hits;
                        }
                    }
                } else if (Array.isArray(value)) {
                    for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i], path: [...path, '[]'] });
                } else if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value) && !value._bsontype) {
                    for (const [k, v] of Object.entries(value)) stack.push({ value: v, path: [...path, k] });
                }
            }
        }
    }
    return result;
}

/** Canary document counts in the 3 verified source-bearing field paths. */
export async function countCanaryInThreeLocations(targetDbOrStore: any, canary: string) {
    const db = resolveDb(targetDbOrStore);
    const has = (v: any) => typeof v === 'string' && v.includes(canary);
    let recordsCode = 0;
    let historiesCode = 0;
    let operationsPendingCode = 0;
    for (const doc of await db.collection('records').find({}).toArray()) if (has(doc.code)) recordsCode++;
    for (const doc of await db.collection('record.histories').find({}).toArray()) if (has(doc.code)) historiesCode++;
    for (const doc of await db.collection('codenavi.operations').find({}).toArray()) {
        if (has(doc.pendingRecord?.code)) operationsPendingCode++;
    }
    return {
        'records.code': recordsCode,
        'record.histories.code': historiesCode,
        'codenavi.operations.pendingRecord.code': operationsPendingCode,
        totalAcrossThree: recordsCode + historiesCode + operationsPendingCode,
    };
}

export async function computeStateDigest(targetDbOrStore: any, onlyCollections?: string[]) {
    const db = resolveDb(targetDbOrStore);
    const names = (
        onlyCollections
            ? onlyCollections
            : (await db.listCollections({}, { nameOnly: true }).toArray())
                  .map((row: any) => row.name)
                  .filter((n: string) => !n.startsWith('system.'))
    ).slice().sort();
    const counts: Record<string, number> = {};
    const canonicalByCollection: Record<string, string[]> = {};
    for (const name of names) {
        const docs = await db.collection(name).find({}).toArray();
        docs.sort((a: any, b: any) => canonicalJson(a._id).localeCompare(canonicalJson(b._id)));
        counts[name] = docs.length;
        canonicalByCollection[name] = docs.map((d: any) => canonicalJson(d));
    }
    const digest = createHash('sha256').update(JSON.stringify(canonicalByCollection)).digest('hex');
    return { digest, counts };
}

export async function exportDatabaseSnapshot(targetDbOrStore: any, options: { collections?: string[] } = {}) {
    const db = resolveDb(targetDbOrStore);
    const names = options.collections
        ? options.collections.slice().sort()
        : (await db.listCollections({}, { nameOnly: true }).toArray())
              .map((row: any) => row.name)
              .filter((n: string) => !n.startsWith('system.'))
              .sort();
    const collections: Record<string, any[]> = {};
    for (const name of names) collections[name] = await db.collection(name).find({}).toArray();
    return { version: 1, collections };
}

export async function writeSnapshotFile(snapshot: any, filePath: string): Promise<void> {
    await writeFile(filePath, EJSON.stringify(snapshot, { relaxed: true }), { mode: 0o600 });
}

export async function readSnapshotFile(filePath: string): Promise<any> {
    return EJSON.parse(await readFile(filePath, 'utf8'), { relaxed: true });
}

/**
 * Live S5 source erasure on test data with closed-gate discipline:
 *   close read gate -> redact live 3 source copies + invalidate cache ->
 *   journal tombstone to INDEPENDENT ledger DB -> verify 0 markers -> reopen gate.
 */
export async function eraseLearnerSource(params: {
    targetDbOrStore: any;
    ledgerDb: any;
    domainId: string;
    uid: number;
    hmacKey: string | Buffer;
    keyId?: string;
    scope?: string;
    cache?: any;
    readGate?: ReadGate;
    forbiddenMarkers?: string[];
    erasedAt?: Date;
}) {
    const {
        targetDbOrStore,
        ledgerDb,
        domainId,
        uid,
        hmacKey,
        keyId = 'erasure-key-1',
        scope = SCOPE_SUBMISSION_SOURCE,
        cache,
        readGate,
        forbiddenMarkers = [],
        erasedAt = new Date(),
    } = params;
    if (readGate) {
        readGate.open = false;
        readGate.state = 'erasing';
        readGate.reason = 'erasure-in-progress';
    }
    const db = resolveDb(targetDbOrStore);
    const ledgerDbName = ledgerDb?.databaseName;
    if (ledgerDbName && ledgerDbName === db.databaseName) {
        throw codedError('ERASURE_LEDGER_NOT_INDEPENDENT', 'tombstone ledger must not live inside the erased database');
    }
    const erasedAtIso = erasedAt.toISOString();
    const erasedAtMs = Date.parse(erasedAtIso);
    const idSet = new Set<string>();
    for (const doc of await db.collection('records').find({ domainId, uid }).toArray()) {
        if (new Date(doc.codenavi?.createdAt).getTime() <= erasedAtMs) idSet.add(String(doc._id));
    }
    for (const op of await db.collection('codenavi.operations').find({ domainId, uid }).toArray()) {
        if (op.recordId && new Date(op.createdAt).getTime() <= erasedAtMs && HEX24.test(String(op.recordId))) {
            idSet.add(String(op.recordId));
        }
    }
    const recordIds = [...idSet].sort();
    const subjectHash = computeSubjectHash(hmacKey, domainId, uid);
    const draft = {
        tombstoneId: randomUUID(),
        subjectHash,
        keyId,
        domainId,
        erasedAt: erasedAtIso,
        scope,
        recordIds,
        schemaVersion: TOMBSTONE_SCHEMA_VERSION,
    };
    validateTombstone(draft);
    const eraseSummary = await applyTombstones(targetDbOrStore, [draft], { hmacKey, cache });
    const tombstone = await recordTombstone(ledgerDb, draft, { journal: true });
    const verification = await scanCollectionsForMarkers(targetDbOrStore, forbiddenMarkers);
    if (forbiddenMarkers.length > 0 && verification.totalOccurrences > 0) {
        throw codedError(
            'ERASURE_LIVE_VERIFY_FAILED',
            `live erasure verification still found ${verification.totalOccurrences} marker occurrences; read gate kept closed`,
        );
    }
    if (readGate) {
        readGate.open = true;
        readGate.state = 'open';
        readGate.reason = 'erasure-verified';
    }
    return { tombstone, subjectHash, eraseSummary, verification, recordIds };
}

/**
 * Restore a pre-erasure snapshot into targetDb and apply the full independent
 * tombstone log BEFORE opening the read gate. Full idempotent replay (rather than
 * watermark-only selection) avoids wall-clock skew misses and is deterministic.
 * On ANY failure the read gate stays closed.
 */
export async function replayAfterRestore(params: {
    backupSnapshot: string | { version: number; collections: Record<string, any[]> };
    liveTombstoneLog: any;
    targetDb: any;
    readGate: ReadGate;
    cache?: any;
    hmacKey?: string | Buffer;
    hmacKeysByKeyId?: Record<string, string | Buffer>;
    forbiddenMarkers?: string[];
    hooks?: {
        afterSnapshotRestoredBeforeReplay?: (ctx: { readGate: ReadGate; targetDb: any }) => Promise<void> | void;
        beforeApplyTombstones?: (ctx: { readGate: ReadGate; tombstoneCount: number }) => Promise<void> | void;
    };
}) {
    const {
        backupSnapshot,
        liveTombstoneLog,
        targetDb,
        readGate,
        cache,
        hmacKey,
        hmacKeysByKeyId,
        forbiddenMarkers = [],
        hooks = {},
    } = params;

    // Fail-closed BEFORE the first await: no reader can observe un-replayed data.
    readGate.open = false;
    readGate.state = 'replaying';
    readGate.reason = 'restore-tombstone-replay';

    try {
        const db = resolveDb(targetDb);
        const { collection: ledgerColl, databaseName: ledgerDbName } = resolveLedgerCollection(liveTombstoneLog);
        if (ledgerDbName && ledgerDbName === db.databaseName) {
            throw codedError('ERASURE_LEDGER_NOT_INDEPENDENT', 'tombstone log shares the restored database namespace');
        }
        const snapshot = typeof backupSnapshot === 'string' ? await readSnapshotFile(backupSnapshot) : backupSnapshot;
        if (!snapshot || snapshot.version !== 1 || !snapshot.collections || typeof snapshot.collections !== 'object') {
            throw codedError('ERASURE_SNAPSHOT_INVALID', 'backupSnapshot must have version 1 and a collections map');
        }

        await clearCacheAll(cache);

        const names = Object.keys(snapshot.collections).sort();
        for (const name of names) {
            const docs = snapshot.collections[name];
            if (!Array.isArray(docs)) throw codedError('ERASURE_SNAPSHOT_INVALID', `collection ${name} must be an array`);
            const coll = db.collection(name);
            await coll.deleteMany({});
            if (docs.length) await coll.insertMany(docs);
        }

        const tombstones = await ledgerColl.find({}).toArray();
        if (hooks.afterSnapshotRestoredBeforeReplay) {
            await hooks.afterSnapshotRestoredBeforeReplay({ readGate, targetDb: db });
        }
        if (hooks.beforeApplyTombstones) {
            await hooks.beforeApplyTombstones({ readGate, tombstoneCount: tombstones.length });
        }

        const replay = await applyTombstones(db, tombstones, { hmacKey, hmacKeysByKeyId, cache });
        const ledgerParentDb = typeof liveTombstoneLog?.databaseName === 'string' && typeof liveTombstoneLog?.collection === 'function'
            ? liveTombstoneLog
            : liveTombstoneLog?.db ?? null;
        let sessionRevocationReplay = { watermarksApplied: 0, sessionsRevoked: 0 };
        if (ledgerParentDb && typeof ledgerParentDb.collection === 'function') {
            const watermarks = await ledgerParentDb.collection(SESSION_REVOCATION_COLLECTION).find({}).toArray();
            if (watermarks.length > 0) {
                sessionRevocationReplay = await applySessionRevocations(db, watermarks, { hmacKey, hmacKeysByKeyId });
                // Verify 0 resurrected sessions remain at or before any revocation watermark.
                for (const w of watermarks) {
                    const key = hmacKeysByKeyId?.[w.keyId] ?? hmacKey;
                    const cutoff = Date.parse(w.revokedAt);
                    const remaining = await db.collection('codenavi.auth.sessions').find({ domainId: w.domainId }).toArray();
                    const resurrected = remaining.filter(
                        (s: any) =>
                            typeof s.uid === 'number' &&
                            computeSubjectHash(key!, w.domainId, s.uid) === w.subjectHash &&
                            new Date(s.createdAt).getTime() <= cutoff,
                    );
                    if (resurrected.length > 0) {
                        throw codedError(
                            'SESSION_REVOCATION_REPLAY_FAILED',
                            `${resurrected.length} revoked session(s) still present after watermark replay; refusing to open reads`,
                        );
                    }
                }
            }
        }
        await clearCacheAll(cache);

        const scan = await scanCollectionsForMarkers(db, forbiddenMarkers);
        if (forbiddenMarkers.length > 0 && scan.totalOccurrences > 0) {
            throw codedError(
                'ERASURE_REPLAY_VERIFY_FAILED',
                `post-replay verification found ${scan.totalOccurrences} marker occurrences; refusing to open reads`,
            );
        }

        // Field-existence verification on the 3 source copies (not only marker search).
        let residualCodeFields = 0;
        const recordIds = [...new Set(replay.affectedRecordIds)].sort();
        const oidList = toObjectIds(recordIds);
        if (oidList.length) {
            residualCodeFields += await db.collection('records').countDocuments({ _id: { $in: oidList }, code: { $exists: true } });
            residualCodeFields += await db
                .collection('record.histories')
                .countDocuments({ rid: { $in: oidList }, code: { $exists: true } });
            residualCodeFields += await db
                .collection('codenavi.operations')
                .countDocuments({ recordId: { $in: oidList }, pendingRecord: { $exists: true } });
        }
        if (residualCodeFields > 0) {
            throw codedError(
                'ERASURE_REPLAY_VERIFY_FAILED',
                `${residualCodeFields} source-bearing documents still carry code/pendingRecord after replay`,
            );
        }

        const state = await computeStateDigest(db);
        readGate.open = true;
        readGate.state = 'open';
        readGate.reason = 'replay-verified';
        return {
            readGateOpen: readGate.open,
            restoredCollections: names,
            tombstoneCount: tombstones.length,
            replay,
            sessionRevocationReplay,
            verification: {
                markerOccurrences: scan.totalOccurrences,
                residualCodeFields,
                fieldPathHits: scan.byFieldPath,
            },
            digest: state.digest,
            counts: state.counts,
        };
    } catch (error) {
        readGate.open = false;
        readGate.state = 'error';
        readGate.reason = `replay-failed-closed: ${(error as Error).message.slice(0, 120)}`;
        throw error;
    }
}

export interface TestReader {
    read(domainId: string, rid: string, uid?: number): Promise<any>;
    cacheHas(domainId: string, rid: string): boolean;
    cacheSize(): number;
    cacheValues(): any[];
    primeCacheForTest(domainId: string, rid: string, value: any): void;
    cacheAdapter: { invalidate: (domainId: string | null, rids: string[]) => void; clear: () => void };
}

/** Test read-through cache reader guarded by the restore/erasure read gate. */
export function createSourceReader(params: { targetDbOrStore: any; readGate: ReadGate }): TestReader {
    const cacheMap = new Map<string, any>();
    const reader: TestReader = {
        async read(domainId: string, rid: string, _uid?: number) {
            if (!params.readGate.open) {
                throw codedError('READ_GATE_CLOSED', 'reads are closed while erasure or post-restore replay is in progress');
            }
            const cacheKey = `${domainId}:${rid}`;
            if (cacheMap.has(cacheKey)) return { ...cacheMap.get(cacheKey), fromCache: true };
            const db = resolveDb(params.targetDbOrStore);
            if (!ObjectId.isValid(rid)) throw codedError('RECORD_NOT_FOUND', 'invalid record id');
            const doc = await db.collection('records').findOne({ _id: new ObjectId(rid), domainId });
            if (!doc) throw codedError('RECORD_NOT_FOUND', `record ${rid} not found`);
            const dto = {
                recordId: String(doc._id),
                domainId: doc.domainId,
                uid: doc.uid,
                source: typeof doc.code === 'string' ? doc.code : null,
                verdict: doc.codenavi?.verdict ?? null,
                lifecycle: doc.codenavi?.lifecycle ?? null,
                score: doc.score ?? 0,
                sourceErased: doc.codenavi?.sourceErased === true,
            };
            cacheMap.set(cacheKey, dto);
            return { ...dto, fromCache: false };
        },
        cacheHas(domainId: string, rid: string) {
            return cacheMap.has(`${domainId}:${rid}`);
        },
        cacheSize() {
            return cacheMap.size;
        },
        cacheValues() {
            return [...cacheMap.values()];
        },
        primeCacheForTest(domainId: string, rid: string, value: any) {
            cacheMap.set(`${domainId}:${rid}`, value);
        },
        cacheAdapter: {
            invalidate(domainId: string | null, rids: string[]) {
                for (const key of [...cacheMap.keys()]) {
                    if (domainId !== null && !key.startsWith(`${domainId}:`)) continue;
                    if (!domainId || rids.includes(key.slice(domainId.length + 1))) cacheMap.delete(key);
                }
            },
            clear() {
                cacheMap.clear();
            },
        },
    };
    return reader;
}
