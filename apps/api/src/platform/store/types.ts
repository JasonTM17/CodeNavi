import type { CreateIndexesOptions, IndexSpecification } from 'mongodb';

export { ObjectId } from 'mongodb';

export interface CursorLike<T = any> {
    project(fields: Record<string, 0 | 1>): CursorLike<T>;
    collation(options: { locale: string }): CursorLike<T>;
    sort(order: Record<string, 1 | -1>): CursorLike<T>;
    skip(n: number): CursorLike<T>;
    limit(n: number): CursorLike<T>;
    toArray(): Promise<T[]>;
}

export interface CollectionLike<T = any> {
    collectionName: string;
    createIndex(keys: IndexSpecification, options?: CreateIndexesOptions): Promise<unknown>;
    findOne(filter: Record<string, any>, options?: { projection?: Record<string, 0 | 1> }): Promise<T | null>;
    insertOne(doc: Record<string, any>): Promise<{ insertedId: any }>;
    updateOne(
        filter: Record<string, any>,
        update: Record<string, any>,
        options?: { upsert?: boolean },
    ): Promise<{ matchedCount: number; modifiedCount: number; upsertedId?: any }>;
    findOneAndUpdate(
        filter: Record<string, any>,
        update: Record<string, any>,
        options?: { returnDocument?: 'before' | 'after'; upsert?: boolean; sort?: Record<string, 1 | -1> },
    ): Promise<T | null>;
    countDocuments(filter?: Record<string, any>): Promise<number>;
    deleteMany(filter: Record<string, any>): Promise<{ deletedCount?: number }>;
    deleteOne(filter: Record<string, any>): Promise<{ deletedCount?: number }>;
    find(filter?: Record<string, any>): CursorLike<T>;
    aggregate(pipeline: Record<string, any>[]): { toArray(): Promise<any[]> };
}

export interface Store {
    readonly kind: 'memory' | 'mongo';
    collection<T = any>(name: string): CollectionLike<T>;
    catalogQuery(params: {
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
    }): Promise<{ items: any[]; total: number }>;
    ping(): Promise<void>;
    close(): Promise<void>;
}
