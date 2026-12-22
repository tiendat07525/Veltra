import { ReplyRef } from '@/types/message';

/**
 * Unsent messages kept in IndexedDB, so a reload, a closed tab or a crash does not lose them.
 * One record per message (`clientMsgId`), with the sender's id so another account signed in on the
 * same browser never sees or sends them. Files are kept as the `File` objects themselves.
 * Never holds tokens. When IndexedDB is not available (private window, blocked storage) every call
 * resolves without doing anything: messages are then kept for this page only, as before.
 */
export interface StoredPending {
  clientMsgId: string;
  userId: string;
  conversationId: string;
  content?: string;
  files: File[];
  replyTo?: ReplyRef;
  // ISO UTC; display only (date separator)
  createdAt: string;
  // Date.now() when it was first queued: after PENDING_TTL_MS it is no longer sent by itself
  queuedAt: number;
}

// A message that could not be sent within this time after it was written is not sent by itself any more
// (the conversation has moved on): it shows "Gửi lỗi" and waits for "Gửi lại" or "Xóa".
export const PENDING_TTL_MS = 15 * 60 * 1000;

export const isExpired = (queuedAt: number, now = Date.now()) => now - queuedAt >= PENDING_TTL_MS;

const DB_NAME = 'veltra-outbox';
const STORE = 'messages';

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: 'clientMsgId' });
        store.createIndex('userId', 'userId');
      };
      req.onsuccess = () => {
        const db = req.result;
        // Another tab deletes or upgrades the database: let it, and open again next time
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

// Runs one request in its own transaction; resolves to its result, or undefined on any failure
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise<T | undefined>((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export const outboxStore = {
  async put(record: StoredPending): Promise<void> {
    await run('readwrite', (s) => s.put(record));
  },

  async remove(clientMsgId: string): Promise<void> {
    await run('readwrite', (s) => s.delete(clientMsgId));
  },

  // This user's unsent messages, oldest first (clientMsgId is a UUIDv7, so it sorts by time)
  async list(userId: string): Promise<StoredPending[]> {
    const rows = await run('readonly', (s) => s.index('userId').getAll(userId) as IDBRequest<StoredPending[]>);
    return (rows ?? []).sort((a, b) => a.queuedAt - b.queuedAt || a.clientMsgId.localeCompare(b.clientMsgId));
  },

  // Sign-out: nothing of this browser's accounts stays behind
  async clear(): Promise<void> {
    await run('readwrite', (s) => s.clear());
  },
};

// Test helper: forget the open connection (a test may delete the database)
export function resetOutboxStoreForTests() {
  dbPromise = null;
}
