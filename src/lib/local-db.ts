/**
 * Local IndexedDB Dexie client for offline caching and sub-10ms UI hydration.
 */
import { Dexie, type EntityTable } from 'dexie';

export interface CachedMemory {
  id: string;
  userId: string;
  state: string;
  content: string;
  updatedAt: number;
  embedding?: number[];
  tags?: string[];
  strength?: number;
}

export class LocalDatabase extends Dexie {
  memories!: EntityTable<CachedMemory, 'id'>;

  constructor() {
    super('AQBLocalDB');
    this.version(1).stores({
      memories: 'id, [userId+state], userId, state, updatedAt'
    });
  }
}

export const localDb = new LocalDatabase();
export default localDb;
