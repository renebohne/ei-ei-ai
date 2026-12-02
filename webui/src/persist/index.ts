/**
 * Persistence (issues 018+): IndexedDB wrappers for jobs, settings,
 * device profiles, and object profiles. Structured persistence goes
 * through here — never `localStorage`.
 */

export { createMemoryObjectProfileStore } from './object-profile-store.js';
export type {
  ObjectProfile,
  ObjectProfileRecord,
  ObjectProfileStore,
} from './object-profile-store.js';
export { createPersistentStores } from './persistent-stores.js';
export type { PersistentStores, StoreBackend } from './persistent-stores.js';
