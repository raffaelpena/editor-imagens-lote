// IndexedDB persistence layer — EditorImagensDB
// Implements the canonical ProjectRepository contract defined in src/core/projects.js.
// Handles schema versioning/migrations, atomic transactions, defensive copies,
// QuotaExceededError, storage unavailability and graceful fallback to MemoryProjectRepository.

import {
  PROJECT_SCHEMA_VERSION,
  StorageError,
  MemoryProjectRepository,
  generateProjectId,
  validateProjectName,
  normalizeProjectSnapshot,
  cloneProjectRecord,
  createDefaultAppState,
  normalizeAppState,
} from '../core/projects.js';

export const DB_NAME = 'EditorImagensDB';
export const DB_VERSION = 2;
export const STORE_PROJECTS = 'projects';
export const STORE_APP_STATE = 'app_state';
export const APP_STATE_KEY = 'workspace';

export function mapIdbError(err, fallbackCode = 'TRANSACTION_FAILED') {
  if (err instanceof StorageError) return err;

  const name = err?.name || '';
  const code = err?.code;

  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014
  ) {
    return new StorageError(
      'QUOTA_EXCEEDED',
      'Espaço de armazenamento local esgotado no navegador. Exclua projetos antigos ou libere espaço.',
      err
    );
  }

  if (name === 'SecurityError' || name === 'NotAllowedError') {
    return new StorageError(
      'UNAVAILABLE',
      'Armazenamento local (IndexedDB) bloqueado ou indisponível neste navegador.',
      err
    );
  }

  return new StorageError(
    fallbackCode,
    err?.message || 'Falha ao acessar o armazenamento local (IndexedDB).',
    err
  );
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

/**
 * Declarative schema migrations executed inside IndexedDB onupgradeneeded.
 *  - v0 -> v1: creates 'projects' (index: updatedAt) and 'app_state' stores.
 *  - v1 -> v2: adds 'name' index on 'projects' and cleans legacy v1 records
 *              (strips deprecated fields like imageCountSnapshot and sets schemaVersion = 2).
 */
export function runMigrations(db, tx, oldVersion, newVersion = DB_VERSION) {
  if (oldVersion < 1 && newVersion >= 1) {
    if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
      const projectsStore = db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      projectsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
    }
    if (!db.objectStoreNames.contains(STORE_APP_STATE)) {
      db.createObjectStore(STORE_APP_STATE, { keyPath: 'key' });
    }
  }

  if (oldVersion < 2 && newVersion >= 2) {
    const projectsStore = tx.objectStore(STORE_PROJECTS);
    if (!projectsStore.indexNames.contains('name')) {
      projectsStore.createIndex('name', 'name', { unique: false });
    }
    // Migrate existing v1 records in-place during the upgrade transaction
    if (oldVersion >= 1) {
      const getAllReq = projectsStore.getAll();
      getAllReq.onsuccess = () => {
        const records = Array.isArray(getAllReq.result) ? getAllReq.result : [];
        for (const rec of records) {
          if (!rec || !rec.id) continue;
          try {
            const migrated = cloneProjectRecord({
              ...rec,
              schemaVersion: PROJECT_SCHEMA_VERSION,
              name: rec.name || 'Projeto Migrado',
              createdAt: rec.createdAt || new Date().toISOString(),
              updatedAt: rec.updatedAt || new Date().toISOString(),
            });
            projectsStore.put(migrated);
          } catch {
            // Skip malformed record rather than aborting migration of healthy records
          }
        }
      };
    }
  }
}

export function openEditorDb({
  dbName = DB_NAME,
  version = DB_VERSION,
  indexedDBImpl = globalThis.indexedDB,
} = {}) {
  return new Promise((resolve, reject) => {
    if (!indexedDBImpl || typeof indexedDBImpl.open !== 'function') {
      reject(
        new StorageError(
          'UNAVAILABLE',
          'IndexedDB não está disponível neste navegador.'
        )
      );
      return;
    }

    let openReq;
    try {
      openReq = indexedDBImpl.open(dbName, version);
    } catch (err) {
      reject(mapIdbError(err, 'UNAVAILABLE'));
      return;
    }

    openReq.onupgradeneeded = (event) => {
      try {
        const db = openReq.result;
        const tx = openReq.transaction;
        const oldVersion = event.oldVersion || 0;
        const newVersion = event.newVersion || version;
        runMigrations(db, tx, oldVersion, newVersion);
      } catch (err) {
        try {
          openReq.transaction?.abort();
        } catch {}
        reject(mapIdbError(err, 'TRANSACTION_FAILED'));
      }
    };

    openReq.onblocked = () => {
      reject(
        new StorageError(
          'UNAVAILABLE',
          'Atualização do armazenamento bloqueada por outra aba aberta.'
        )
      );
    };

    openReq.onerror = () => {
      reject(mapIdbError(openReq.error, 'UNAVAILABLE'));
    };

    openReq.onsuccess = () => {
      const db = openReq.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {}
      };
      resolve(db);
    };
  });
}

export class IndexedDbProjectRepository {
  constructor(db) {
    if (!db) {
      throw new StorageError('UNAVAILABLE', 'Instância do IndexedDB inválida.');
    }
    this.isPersistent = true;
    this._db = db;
  }

  _withTransaction(storeNames, mode, executor) {
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = this._db.transaction(storeNames, mode);
      } catch (err) {
        reject(mapIdbError(err, 'TRANSACTION_FAILED'));
        return;
      }

      let resultValue;
      let hasSettled = false;

      const fail = (err) => {
        if (hasSettled) return;
        hasSettled = true;
        reject(mapIdbError(err, 'TRANSACTION_FAILED'));
      };

      tx.oncomplete = () => {
        if (hasSettled) return;
        hasSettled = true;
        resolve(resultValue);
      };

      tx.onerror = () => fail(tx.error || new Error('Erro na transação do IndexedDB.'));
      tx.onabort = () => fail(tx.error || new Error('Transação do IndexedDB abortada.'));

      Promise.resolve()
        .then(() => executor(tx))
        .then((val) => {
          resultValue = val;
        })
        .catch((err) => {
          try {
            tx.abort();
          } catch {}
          fail(err);
        });
    });
  }

  async list() {
    const records = await this._withTransaction([STORE_PROJECTS], 'readonly', async (tx) => {
      const store = tx.objectStore(STORE_PROJECTS);
      return requestToPromise(store.getAll());
    });

    const safe = [];
    for (const rec of Array.isArray(records) ? records : []) {
      if (!rec || !rec.id) continue;
      try {
        safe.push(cloneProjectRecord(rec));
      } catch {
        // Ignore corrupted record instead of breaking the whole list
      }
    }

    return safe.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const rec = await this._withTransaction([STORE_PROJECTS], 'readonly', async (tx) => {
      const store = tx.objectStore(STORE_PROJECTS);
      return requestToPromise(store.get(id));
    });
    return rec ? cloneProjectRecord(rec) : null;
  }

  async create({ name, snapshot = {} } = {}) {
    const check = validateProjectName(name);
    if (!check.valid) throw new StorageError('INVALID_DATA', check.error);

    const normalized = normalizeProjectSnapshot(snapshot);
    const now = new Date().toISOString();
    const project = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: generateProjectId(),
      name: check.name,
      createdAt: now,
      updatedAt: now,
      ...normalized,
    };

    const stored = cloneProjectRecord(project);
    await this._withTransaction([STORE_PROJECTS], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORE_PROJECTS);
      await requestToPromise(store.add(stored));
    });

    return cloneProjectRecord(stored);
  }

  async update(id, snapshot = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');
    }
    const normalized = normalizeProjectSnapshot(snapshot);

    const updated = await this._withTransaction([STORE_PROJECTS], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORE_PROJECTS);
      const existing = await requestToPromise(store.get(id));
      if (!existing) {
        throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');
      }
      const next = cloneProjectRecord({
        ...existing,
        ...normalized,
        schemaVersion: PROJECT_SCHEMA_VERSION,
        id: existing.id,
        name: existing.name,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString(),
      });
      await requestToPromise(store.put(next));
      return next;
    });

    return cloneProjectRecord(updated);
  }

  async rename(id, newName) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');
    }
    const check = validateProjectName(newName);
    if (!check.valid) throw new StorageError('INVALID_DATA', check.error);

    const updated = await this._withTransaction([STORE_PROJECTS], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORE_PROJECTS);
      const existing = await requestToPromise(store.get(id));
      if (!existing) {
        throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');
      }
      const next = cloneProjectRecord({
        ...existing,
        name: check.name,
        updatedAt: new Date().toISOString(),
      });
      await requestToPromise(store.put(next));
      return next;
    });

    return cloneProjectRecord(updated);
  }

  async duplicate(id, customName) {
    const existing = await this.get(id);
    if (!existing) throw new StorageError('NOT_FOUND', 'Projeto não encontrado.');

    const baseName = customName || `${existing.name} (cópia)`;
    const truncated = baseName.length > 80 ? baseName.slice(0, 80).trim() : baseName;
    return this.create({ name: truncated, snapshot: existing });
  }

  async remove(id) {
    if (typeof id !== 'string' || !id.trim()) return false;

    return this._withTransaction([STORE_PROJECTS, STORE_APP_STATE], 'readwrite', async (tx) => {
      const projectsStore = tx.objectStore(STORE_PROJECTS);
      const existing = await requestToPromise(projectsStore.get(id));
      if (!existing) return false;

      await requestToPromise(projectsStore.delete(id));

      // Keep app_state consistent if the active project was deleted
      const stateStore = tx.objectStore(STORE_APP_STATE);
      const currentState = await requestToPromise(stateStore.get(APP_STATE_KEY));
      if (currentState && currentState.activeProjectId === id) {
        const nextState = {
          key: APP_STATE_KEY,
          ...normalizeAppState({
            ...currentState,
            activeProjectId: null,
            isDirty: false,
            updatedAt: new Date().toISOString(),
          }),
        };
        await requestToPromise(stateStore.put(nextState));
      }
      return true;
    });
  }

  async clear() {
    await this._withTransaction([STORE_PROJECTS, STORE_APP_STATE], 'readwrite', async (tx) => {
      await requestToPromise(tx.objectStore(STORE_PROJECTS).clear());
      await requestToPromise(tx.objectStore(STORE_APP_STATE).clear());
    });
  }

  async getAppState() {
    const rec = await this._withTransaction([STORE_APP_STATE], 'readonly', async (tx) => {
      return requestToPromise(tx.objectStore(STORE_APP_STATE).get(APP_STATE_KEY));
    });
    if (!rec) return createDefaultAppState();
    try {
      return normalizeAppState(rec);
    } catch {
      return createDefaultAppState();
    }
  }

  async saveAppState(patch = {}) {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new StorageError('INVALID_DATA', 'Estado da aplicação inválido.');
    }

    const saved = await this._withTransaction([STORE_APP_STATE], 'readwrite', async (tx) => {
      const store = tx.objectStore(STORE_APP_STATE);
      const existing = (await requestToPromise(store.get(APP_STATE_KEY))) || createDefaultAppState();
      const merged = normalizeAppState({
        ...existing,
        ...patch,
        updatedAt: new Date().toISOString(),
      });
      await requestToPromise(store.put({ key: APP_STATE_KEY, ...merged }));
      return merged;
    });

    return normalizeAppState(saved);
  }

  async clearAppState() {
    await this._withTransaction([STORE_APP_STATE], 'readwrite', async (tx) => {
      await requestToPromise(tx.objectStore(STORE_APP_STATE).delete(APP_STATE_KEY));
    });
  }

  close() {
    try {
      this._db.close();
    } catch {}
  }
}

/**
 * Opens IndexedDB repository with safe fallback to MemoryProjectRepository
 * when IndexedDB is unavailable or blocked.
 */
export async function createProjectRepository(options = {}) {
  try {
    const db = await openEditorDb(options);
    return {
      repository: new IndexedDbProjectRepository(db),
      fallbackReason: null,
    };
  } catch (err) {
    const mapped = mapIdbError(err, 'UNAVAILABLE');
    return {
      repository: new MemoryProjectRepository(),
      fallbackReason: mapped,
    };
  }
}

export async function estimateStorageUsage(storageManager = globalThis.navigator?.storage) {
  if (!storageManager || typeof storageManager.estimate !== 'function') return null;
  try {
    const { usage = 0, quota = 0 } = await storageManager.estimate();
    const percent = quota > 0 ? Math.round((usage / quota) * 1000) / 10 : 0;
    return { usage, quota, percent };
  } catch {
    return null;
  }
}
