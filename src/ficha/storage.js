// Persistência isolada em IndexedDB próprio: EditorImagensFicha (v1)
// Totalmente separado de EditorImagensDB (projetos) e EditorImagensCatalog (catálogo).
// Salva apenas metadados leves e textos — nunca grava blobs pesados de imagem.

export const FICHA_DB_NAME = 'EditorImagensFicha';
export const FICHA_DB_VERSION = 1;
const STORE_ITEMS = 'items';
const STORE_SETTINGS = 'settings';

export function openFichaDb(indexedDBImpl = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!indexedDBImpl || typeof indexedDBImpl.open !== 'function') {
      reject(new Error('IndexedDB indisponível'));
      return;
    }
    const req = indexedDBImpl.open(FICHA_DB_NAME, FICHA_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ITEMS)) {
        db.createObjectStore(STORE_ITEMS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
      }
    };
    req.onerror = () => reject(req.error || new Error('Falha ao abrir EditorImagensFicha'));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function runTx(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let out;
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transação abortada'));
    fn(tx, (val) => {
      out = val;
    });
  });
}

function sanitizeForStorage(item) {
  // Remove explicitamente qualquer campo de sessão (File/Blob/ObjectURL)
  const { _sessionFile, _sessionObjectUrl, ...clean } = item;
  return clean;
}

export async function createFichaStorage(indexedDBImpl = globalThis.indexedDB) {
  let db = null;
  try {
    db = await openFichaDb(indexedDBImpl);
  } catch {
    db = null;
  }

  // Fallback seguro em memória se IndexedDB estiver bloqueado (ex.: aba anônima restrita)
  if (!db) {
    const memItems = new Map();
    const memSettings = new Map();
    return {
      isPersistent: false,
      async listItems() {
        return Array.from(memItems.values());
      },
      async putItem(item) {
        memItems.set(item.id, sanitizeForStorage(item));
      },
      async putMany(items) {
        for (const it of items) memItems.set(it.id, sanitizeForStorage(it));
      },
      async deleteItem(id) {
        memItems.delete(id);
      },
      async clearItems() {
        memItems.clear();
      },
      async getSetting(key, fallback) {
        return memSettings.has(key) ? memSettings.get(key) : fallback;
      },
      async setSetting(key, value) {
        memSettings.set(key, value);
      },
      close() {},
    };
  }

  return {
    isPersistent: true,
    async listItems() {
      return runTx(db, [STORE_ITEMS], 'readonly', (tx, done) => {
        const req = tx.objectStore(STORE_ITEMS).getAll();
        req.onsuccess = () => done(req.result || []);
      });
    },
    async putItem(item) {
      return runTx(db, [STORE_ITEMS], 'readwrite', (tx) => {
        tx.objectStore(STORE_ITEMS).put(sanitizeForStorage(item));
      });
    },
    async putMany(items) {
      return runTx(db, [STORE_ITEMS], 'readwrite', (tx) => {
        const store = tx.objectStore(STORE_ITEMS);
        for (const it of items) store.put(sanitizeForStorage(it));
      });
    },
    async deleteItem(id) {
      return runTx(db, [STORE_ITEMS], 'readwrite', (tx) => {
        tx.objectStore(STORE_ITEMS).delete(id);
      });
    },
    async clearItems() {
      return runTx(db, [STORE_ITEMS], 'readwrite', (tx) => {
        tx.objectStore(STORE_ITEMS).clear();
      });
    },
    async getSetting(key, fallback) {
      return runTx(db, [STORE_SETTINGS], 'readonly', (tx, done) => {
        const req = tx.objectStore(STORE_SETTINGS).get(key);
        req.onsuccess = () => done(req.result ? req.result.value : fallback);
      });
    },
    async setSetting(key, value) {
      return runTx(db, [STORE_SETTINGS], 'readwrite', (tx) => {
        tx.objectStore(STORE_SETTINGS).put({ key, value });
      });
    },
    close() {
      db.close();
    },
  };
}
