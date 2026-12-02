/**
 * Browser persistence selection + IndexedDB adapter with automatic
 * in-memory fallback.
 */

import {
  createMemoryObjectProfileStore,
  type ObjectProfileRecord,
  type ObjectProfileStore,
} from './object-profile-store.js';
import {
  portKeyEquals,
  type PortKey,
  type ProfileStore,
  type StoredProfile,
} from '../profiles/profile-store.js';

export type StoreBackend = 'indexeddb' | 'memory';

export interface PersistentStores {
  objectProfiles: ObjectProfileStore;
  deviceProfiles: ProfileStore;
  backend: StoreBackend;
  notice: string | null;
  ready: Promise<void>;
}

const DB_NAME = 'eieiai-webui';
const DB_VERSION = 1;
const OBJECT_STORE = 'objectProfiles';
const DEVICE_STORE = 'deviceProfiles';

function createMemoryProfileStore(): ProfileStore {
  const entries: Array<{ key: PortKey; profile: StoredProfile }> = [];
  return {
    async save(key: PortKey, profile: StoredProfile): Promise<void> {
      const idx = entries.findIndex((e) => portKeyEquals(e.key, key));
      if (idx >= 0) {
        entries[idx] = { key: { ...key }, profile: { ...profile } };
      } else {
        entries.push({ key: { ...key }, profile: { ...profile } });
      }
    },
    async load(key: PortKey): Promise<StoredProfile | null> {
      const found = entries.find((e) => portKeyEquals(e.key, key));
      return found ? { ...found.profile } : null;
    },
  };
}

function serializePortKey(key: PortKey): string {
  return `${key.usbVendorId}:${key.usbProductId}:${key.serialNumber ?? ''}`;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OBJECT_STORE)) {
        db.createObjectStore(OBJECT_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(DEVICE_STORE)) {
        db.createObjectStore(DEVICE_STORE, { keyPath: 'portKey' });
      }
    };
    req.onsuccess = () => finish(() => resolve(req.result));
    req.onerror = () =>
      finish(() => reject(req.error ?? new Error('IndexedDB open failed')));
  });
}

export function createPersistentStores(
  options: { indexedDB?: IDBFactory } = {},
): PersistentStores {
  const memObjects = createMemoryObjectProfileStore();
  const memDevices = createMemoryProfileStore();

  if (!options.indexedDB) {
    return {
      objectProfiles: memObjects,
      deviceProfiles: memDevices,
      backend: 'memory',
      notice: 'IndexedDB unavailable; using in-memory storage for this session.',
      ready: Promise.resolve(),
    };
  }

  let db: IDBDatabase | null = null;
  const stores: PersistentStores = {
    backend: 'indexeddb',
    notice: null,
    ready: Promise.resolve(),
    objectProfiles: {
      async list(): Promise<ObjectProfileRecord[]> {
        await stores.ready;
        if (!db) return memObjects.list();
        const tx = db.transaction(OBJECT_STORE, 'readonly');
        return idbRequest(tx.objectStore(OBJECT_STORE).getAll());
      },
      async get(id: string): Promise<ObjectProfileRecord | null> {
        await stores.ready;
        if (!db) return memObjects.get(id);
        const tx = db.transaction(OBJECT_STORE, 'readonly');
        const res = await idbRequest(tx.objectStore(OBJECT_STORE).get(id));
        return res ?? null;
      },
      async save(record: ObjectProfileRecord): Promise<void> {
        await stores.ready;
        if (!db) return memObjects.save(record);
        const tx = db.transaction(OBJECT_STORE, 'readwrite');
        await idbRequest(tx.objectStore(OBJECT_STORE).put({ ...record }));
      },
      async delete(id: string): Promise<void> {
        await stores.ready;
        if (!db) return memObjects.delete(id);
        const tx = db.transaction(OBJECT_STORE, 'readwrite');
        await idbRequest(tx.objectStore(OBJECT_STORE).delete(id));
      },
    },
    deviceProfiles: {
      async save(key: PortKey, profile: StoredProfile): Promise<void> {
        await stores.ready;
        if (!db) return memDevices.save(key, profile);
        const tx = db.transaction(DEVICE_STORE, 'readwrite');
        await idbRequest(
          tx.objectStore(DEVICE_STORE).put({
            portKey: serializePortKey(key),
            ...profile,
          }),
        );
      },
      async load(key: PortKey): Promise<StoredProfile | null> {
        await stores.ready;
        if (!db) return memDevices.load(key);
        const tx = db.transaction(DEVICE_STORE, 'readonly');
        const res = (await idbRequest(
          tx.objectStore(DEVICE_STORE).get(serializePortKey(key)),
        )) as ({ portKey: string } & StoredProfile) | undefined;
        return res ? { profileId: res.profileId, baud: res.baud } : null;
      },
    },
  };

  stores.ready = (async () => {
    try {
      db = await openDatabase(options.indexedDB!);
    } catch (err) {
      db = null;
      stores.backend = 'memory';
      const msg = err instanceof Error ? err.message : String(err);
      stores.notice = `IndexedDB failed to open (${msg}); falling back to in-memory storage.`;
    }
  })();

  return stores;
}
