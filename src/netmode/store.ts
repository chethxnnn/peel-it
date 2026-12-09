import { LABELS_SELECTOR } from './types';
import type { NetCall, NetConsole, NetInteraction, NetShot, NetUiChange } from './types';

/**
 * Network mode storage: IndexedDB in the extension's origin, shared by
 * the service worker (writer), the offscreen exporter and the side
 * panel (readers). chrome.storage.session caps at 10 MB; a Network
 * session keeps whole response bodies, so it needs a store without a
 * practical size limit. Data lives until the user clears it from the
 * panel or the extension is removed.
 */

const DB_NAME = 'peel-net';
const DB_VERSION = 2;
const STORES = ['calls', 'interactions', 'ui', 'console', 'shots'] as const;
type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openNetDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { autoIncrement: true });
          store.createIndex('session', 'sessionId', { unique: false });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('IndexedDB open failed'));
    };
  });
  return dbPromise;
}

async function putMany(store: StoreName, rows: unknown[]): Promise<void> {
  if (rows.length === 0) return;
  const db = await openNetDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const row of rows) os.add(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
  });
}

async function readSession<T>(store: StoreName, sessionId: string): Promise<T[]> {
  const db = await openNetDb();
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).index('session').getAll(IDBKeyRange.only(sessionId));
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
}

export const putCalls = (rows: NetCall[]): Promise<void> => putMany('calls', rows);
export const putInteractions = (rows: NetInteraction[]): Promise<void> => putMany('interactions', rows);
export const putUiChanges = (rows: NetUiChange[]): Promise<void> => putMany('ui', rows);
export const putConsole = (rows: NetConsole[]): Promise<void> => putMany('console', rows);
export const putShots = (rows: NetShot[]): Promise<void> => putMany('shots', rows);

export async function loadSession(sessionId: string): Promise<{
  calls: NetCall[];
  interactions: NetInteraction[];
  ui: NetUiChange[];
  /** v1.2: label/value snapshots of the screen (for the OData field map), kept apart from UI changes. */
  labels: NetUiChange[];
  console: NetConsole[];
  shots: NetShot[];
}> {
  const [calls, interactions, ui, consoleRows, shots] = await Promise.all([
    readSession<NetCall>('calls', sessionId),
    readSession<NetInteraction>('interactions', sessionId),
    readSession<NetUiChange>('ui', sessionId),
    readSession<NetConsole>('console', sessionId),
    readSession<NetShot>('shots', sessionId),
  ]);
  calls.sort((a, b) => a.seq - b.seq);
  interactions.sort((a, b) => a.t - b.t);
  ui.sort((a, b) => a.t - b.t);
  consoleRows.sort((a, b) => a.t - b.t);
  shots.sort((a, b) => a.t - b.t);
  const labels = ui.filter((u) => u.selector === LABELS_SELECTOR);
  return { calls, interactions, ui: ui.filter((u) => u.selector !== LABELS_SELECTOR), labels, console: consoleRows, shots };
}

export async function deleteSession(sessionId: string): Promise<void> {
  const db = await openNetDb();
  await Promise.all(
    STORES.map(
      (store) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(store, 'readwrite');
          const req = tx.objectStore(store).index('session').openCursor(IDBKeyRange.only(sessionId));
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            }
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
        }),
    ),
  );
}
