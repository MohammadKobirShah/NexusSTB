const LS_SEED_KEY = 'nexus_stb_seed_v2';
const LS_LAST_SYNC_KEY = 'nexus_stb_vault_synced_at';
const LS_EXPLICIT_LOGOUT_KEY = 'nexus_stb_explicit_logout';

const IDB_NAME = 'NexusStbPersistenceDB';
const IDB_STORE = 'sealed_vaults';
const IDB_FULL_KEY = 'full_vault_v2';

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveBrowserVault(compactSeed: string, fullVault: string): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    if (compactSeed) {
      localStorage.setItem(LS_SEED_KEY, compactSeed);
      localStorage.setItem(LS_LAST_SYNC_KEY, nowIso);
    }
  } catch {
    // ignore storage quota errors
  }

  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(fullVault || compactSeed, IDB_FULL_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadBestStoredVault(): Promise<string | null> {
  const db = await openVaultDb();
  if (db) {
    const fromIdb = await new Promise<string | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(IDB_FULL_KEY);
        req.onsuccess = () => {
          db.close();
          resolve(typeof req.result === 'string' && req.result ? req.result : null);
        };
        req.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        db.close();
        resolve(null);
      }
    });
    if (fromIdb) return fromIdb;
  }

  try {
    return localStorage.getItem(LS_SEED_KEY);
  } catch {
    return null;
  }
}

export function getLastVaultSyncTime(): string | null {
  try {
    return localStorage.getItem(LS_LAST_SYNC_KEY);
  } catch {
    return null;
  }
}

export function setExplicitLogoutFlag(loggedOut: boolean): void {
  try {
    if (loggedOut) {
      localStorage.setItem(LS_EXPLICIT_LOGOUT_KEY, '1');
    } else {
      localStorage.removeItem(LS_EXPLICIT_LOGOUT_KEY);
    }
  } catch {
    // ignore
  }
}

export function wasExplicitlyLoggedOut(): boolean {
  try {
    return localStorage.getItem(LS_EXPLICIT_LOGOUT_KEY) === '1';
  } catch {
    return false;
  }
}
