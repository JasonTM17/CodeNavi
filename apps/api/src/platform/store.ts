// Shared platform boundary facade for the datastore contract.
// Implementations live under store/: types (ports), query (MemoryStore helpers),
// memory-store (dev/test) and mongo-store (production).
export { ObjectId } from 'mongodb';
export type { CursorLike, CollectionLike, Store } from './store/types.ts';
export { matchesFilter } from './store/query.ts';
export { MemoryCollection, MemoryStore } from './store/memory-store.ts';
export { MongoStore } from './store/mongo-store.ts';
