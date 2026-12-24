import { MongoClient } from 'mongodb';
import type { Collection, Db } from 'mongodb';
import type { CollectionLike, Store } from './types.ts';
import { escapeRegExp, normalizeCatalogTag } from './query.ts';

export class MongoStore implements Store {
    public readonly kind = 'mongo' as const;
    public readonly db: Db;
    private readonly client?: MongoClient;

    constructor(db: Db, client?: MongoClient) {
        this.db = db;
        this.client = client;
    }

    static async connect(uri: string, dbName?: string): Promise<MongoStore> {
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
        await client.connect();
        const db = dbName ? client.db(dbName) : client.db();
        return new MongoStore(db, client);
    }

    collection<T = any>(name: string): CollectionLike<T> {
        return this.db.collection(name) as unknown as Collection<any> as unknown as CollectionLike<T>;
    }

    async catalogQuery(params: {
        domainId: string;
        uid: number;
        includeHidden: boolean;
        q?: string;
        tag?: string;
        difficulty?: string;
        mode?: string;
        progress?: string;
        page: number;
        pageSize: number;
    }): Promise<{ items: any[]; total: number }> {
        const match: Record<string, any> = { domainId: params.domainId };
        if (!params.includeHidden) {
            match.$or = [{ hidden: { $ne: true } }, { owner: params.uid }];
        }
        const contentMatch: Record<string, any> = { 'revision.status': 'published' };
        if (params.q) {
            const escaped = escapeRegExp(params.q);
            contentMatch['revision.manifest.title'] = { $regex: escaped, $options: 'i' };
        }
        const tag = normalizeCatalogTag(params.tag);
        if (tag) {
            contentMatch['revision.manifest.tags'] = { $regex: `^${escapeRegExp(tag)}$`, $options: 'i' };
        }
        if (params.difficulty) contentMatch['revision.manifest.difficulty'] = params.difficulty;
        if (params.mode) contentMatch['revision.manifest.mode'] = params.mode;

        const pipeline: Record<string, any>[] = [
            { $match: match },
            {
                $lookup: {
                    from: 'codenavi.publications',
                    let: { pid: '$docId' },
                    pipeline: [{ $match: { domainId: params.domainId, $expr: { $eq: ['$problemId', '$$pid'] } } }],
                    as: 'publication',
                },
            },
            { $unwind: '$publication' },
            {
                $lookup: {
                    from: 'codenavi.revisions',
                    localField: 'publication.revisionId',
                    foreignField: '_id',
                    as: 'revision',
                },
            },
            { $unwind: '$revision' },
            { $match: contentMatch },
            {
                $lookup: {
                    from: 'records',
                    let: { pid: '$docId' },
                    pipeline: [
                        {
                            $match: {
                                domainId: params.domainId,
                                uid: params.uid,
                                'codenavi.purpose': 'submit',
                                $expr: { $eq: ['$pid', '$$pid'] },
                            },
                        },
                        {
                            $group: {
                                _id: null,
                                solved: {
                                    $max: {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $eq: ['$codenavi.lifecycle', 'finished'] },
                                                    { $eq: ['$codenavi.verdict', 'AC'] },
                                                ],
                                            },
                                            1,
                                            0,
                                        ],
                                    },
                                },
                                bestStars: {
                                    $max: {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $eq: ['$codenavi.lifecycle', 'finished'] },
                                                    { $eq: ['$codenavi.verdict', 'AC'] },
                                                ],
                                            },
                                            { $ifNull: ['$codenavi.stars', 0] },
                                            0,
                                        ],
                                    },
                                },
                            },
                        },
                    ],
                    as: 'learning',
                },
            },
            {
                $set: {
                    progress: {
                        $cond: [
                            { $gt: [{ $size: '$learning' }, 0] },
                            { $cond: [{ $eq: [{ $arrayElemAt: ['$learning.solved', 0] }, 1] }, 'solved', 'attempted'] },
                            'unattempted',
                        ],
                    },
                    bestStars: { $ifNull: [{ $arrayElemAt: ['$learning.bestStars', 0] }, 0] },
                },
            },
        ];
        if (params.progress) pipeline.push({ $match: { progress: params.progress } });
        pipeline.push(
            { $sort: { docId: 1 } },
            {
                $facet: {
                    items: [{ $skip: (params.page - 1) * params.pageSize }, { $limit: params.pageSize }],
                    total: [{ $count: 'count' }],
                },
            },
        );
        const [result] = await this.db.collection('problems').aggregate(pipeline).toArray();
        const rawItems = result?.items || [];
        const bookmarkColl = this.db.collection('bookmarks');
        const pids = rawItems.map((item: any) => item.docId);
        const bookmarkDocs = pids.length
            ? await bookmarkColl.find({ domainId: params.domainId, uid: params.uid, pid: { $in: pids }, star: true }).toArray()
            : [];
        const bookmarkSet = new Set(bookmarkDocs.map((b: any) => b.pid));

        return {
            items: rawItems.map((item: any) => ({
                pdoc: item,
                revision: item.revision,
                progress: item.progress,
                bestStars: item.bestStars || 0,
                bookmarked: bookmarkSet.has(item.docId),
            })),
            total: result?.total?.[0]?.count || 0,
        };
    }

    async ping(): Promise<void> {
        await this.db.admin().ping();
    }

    async close(): Promise<void> {
        if (this.client) await this.client.close();
    }
}
