import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DB_NAME,
  DB_VERSION,
  STORE_PROJECTS,
  STORE_APP_STATE,
  openEditorDb,
  IndexedDbProjectRepository,
  createProjectRepository,
  estimateStorageUsage,
} from '../src/storage/idb.js';
import { StorageError, PROJECT_SCHEMA_VERSION } from '../src/core/projects.js';

// ------------------------------------------------------------------
// Lightweight in-memory IndexedDB harness with fault injection
// Supports versioning, migrations, transactions, abort & QuotaExceededError
// ------------------------------------------------------------------
function makeNameList(set) {
  return {
    contains: (n) => set.has(n),
    get length() {
      return set.size;
    },
  };
}

function createFakeIndexedDB() {
  const databases = new Map();
  const faults = {
    failOpenWith: null,
    throwSyncOnOpen: null,
    blockOpen: false,
    failNextWriteWith: null,
    failNextReadWith: null,
  };

  function makeRequest() {
    return { result: undefined, error: null, onsuccess: null, onerror: null };
  }

  function createDbHandle(dbRecord) {
    const handle = {
      name: dbRecord.name,
      get version() {
        return dbRecord.version;
      },
      get objectStoreNames() {
        return makeNameList(new Set(dbRecord.stores.keys()));
      },
      onversionchange: null,
      closed: false,
      createObjectStore(storeName, opts = {}) {
        if (!dbRecord.stores.has(storeName)) {
          dbRecord.stores.set(storeName, {
            keyPath: opts.keyPath,
            indexes: new Set(),
            data: new Map(),
          });
        }
        return makeStoreFacade(dbRecord.stores.get(storeName), null, null);
      },
      transaction(storeNames, mode = 'readonly') {
        if (handle.closed) throw new Error('Database connection is closing');
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const n of names) {
          if (!dbRecord.stores.has(n)) throw new Error(`Object store not found: ${n}`);
        }

        // Snapshot data for rollback on abort
        const backup = new Map();
        if (mode === 'readwrite') {
          for (const n of names) {
            const st = dbRecord.stores.get(n);
            backup.set(n, new Map(Array.from(st.data.entries()).map(([k, v]) => [k, structuredClone(v)])));
          }
        }

        const tx = {
          mode,
          error: null,
          aborted: false,
          completed: false,
          oncomplete: null,
          onerror: null,
          onabort: null,
          _pendingOps: 0,
          objectStore(name) {
            if (!names.includes(name)) throw new Error(`Store ${name} not in transaction scope`);
            return makeStoreFacade(dbRecord.stores.get(name), tx, mode);
          },
          abort(err = null) {
            if (tx.aborted || tx.completed) return;
            tx.aborted = true;
            if (err) tx.error = err;
            if (mode === 'readwrite') {
              for (const [n, snap] of backup.entries()) {
                dbRecord.stores.get(n).data = snap;
              }
            }
            queueMicrotask(() => {
              if (tx.onabort) tx.onabort({ target: tx });
            });
          },
          _commitTimer: null,
          _scheduleCheckComplete() {
            if (tx._commitTimer) clearTimeout(tx._commitTimer);
            tx._commitTimer = setTimeout(() => {
              tx._commitTimer = null;
              if (!tx.aborted && !tx.completed && tx._pendingOps === 0) {
                tx.completed = true;
                if (tx.oncomplete) tx.oncomplete({ target: tx });
              }
            }, 0);
          },
        };

        tx._scheduleCheckComplete();
        return tx;
      },
      close() {
        handle.closed = true;
      },
    };
    return handle;
  }

  function makeStoreFacade(storeRec, tx, mode) {
    function runOp(isWrite, fn) {
      const req = makeRequest();
      if (tx) tx._pendingOps++;

      queueMicrotask(() => {
        try {
          if (tx?.aborted) return;
          if (isWrite && mode === 'readonly') {
            throw new Error('ReadOnlyError: cannot write in readonly transaction');
          }
          if (isWrite && faults.failNextWriteWith) {
            const err = faults.failNextWriteWith;
            faults.failNextWriteWith = null;
            throw err;
          }
          if (!isWrite && faults.failNextReadWith) {
            const err = faults.failNextReadWith;
            faults.failNextReadWith = null;
            throw err;
          }
          req.result = fn();
          if (req.onsuccess) req.onsuccess({ target: req });
        } catch (err) {
          req.error = err;
          if (req.onerror) req.onerror({ target: req });
          if (tx && !tx.aborted) {
            tx.error = err;
            if (tx.onerror) tx.onerror({ target: tx });
            tx.abort(err);
          }
        } finally {
          if (tx) {
            tx._pendingOps--;
            tx._scheduleCheckComplete();
          }
        }
      });

      return req;
    }

    return {
      get indexNames() {
        return makeNameList(storeRec.indexes);
      },
      createIndex(name) {
        storeRec.indexes.add(name);
        return { name };
      },
      add(val) {
        return runOp(true, () => {
          const key = val[storeRec.keyPath];
          if (storeRec.data.has(key)) throw new Error('ConstraintError: key already exists');
          storeRec.data.set(key, structuredClone(val));
          return key;
        });
      },
      put(val) {
        return runOp(true, () => {
          const key = val[storeRec.keyPath];
          storeRec.data.set(key, structuredClone(val));
          return key;
        });
      },
      get(key) {
        return runOp(false, () => {
          const v = storeRec.data.get(key);
          return v === undefined ? undefined : structuredClone(v);
        });
      },
      getAll() {
        return runOp(false, () => Array.from(storeRec.data.values()).map((v) => structuredClone(v)));
      },
      delete(key) {
        return runOp(true, () => {
          storeRec.data.delete(key);
        });
      },
      clear() {
        return runOp(true, () => {
          storeRec.data.clear();
        });
      },
    };
  }

  return {
    faults,
    databases,
    open(name, version = 1) {
      if (faults.throwSyncOnOpen) {
        const err = faults.throwSyncOnOpen;
        faults.throwSyncOnOpen = null;
        throw err;
      }

      const openReq = {
        result: null,
        error: null,
        transaction: null,
        onupgradeneeded: null,
        onblocked: null,
        onsuccess: null,
        onerror: null,
      };

      queueMicrotask(() => {
        if (faults.blockOpen) {
          faults.blockOpen = false;
          if (openReq.onblocked) openReq.onblocked({});
          return;
        }
        if (faults.failOpenWith) {
          const err = faults.failOpenWith;
          faults.failOpenWith = null;
          openReq.error = err;
          if (openReq.onerror) openReq.onerror({ target: openReq });
          return;
        }

        let dbRecord = databases.get(name);
        const oldVersion = dbRecord ? dbRecord.version : 0;
        if (!dbRecord) {
          dbRecord = { name, version: 0, stores: new Map() };
          databases.set(name, dbRecord);
        }

        const handle = createDbHandle(dbRecord);
        openReq.result = handle;

        if (version > oldVersion) {
          dbRecord.version = version;
          // Upgrade transaction can access any existing or newly created store
          const upgradeTx = {
            mode: 'versionchange',
            aborted: false,
            error: null,
            objectStore(storeName) {
              return makeStoreFacade(dbRecord.stores.get(storeName), null, 'readwrite');
            },
            abort(err) {
              upgradeTx.aborted = true;
              upgradeTx.error = err;
            },
          };
          openReq.transaction = upgradeTx;
          if (openReq.onupgradeneeded) {
            openReq.onupgradeneeded({ oldVersion, newVersion: version, target: openReq });
          }
          // Wait one tick for async getAll/put inside migration
          setTimeout(() => {
            if (!upgradeTx.aborted && openReq.onsuccess) {
              openReq.onsuccess({ target: openReq });
            }
          }, 15);
        } else {
          if (openReq.onsuccess) openReq.onsuccess({ target: openReq });
        }
      });

      return openReq;
    },
  };
}

// ------------------------------------------------------------------
// Tests
// ------------------------------------------------------------------
test('IndexedDbProjectRepository supports full CRUD, appState, persistence across reopen and strict project isolation', async () => {
  const fakeIdb = createFakeIndexedDB();
  const { repository: repo1, fallbackReason } = await createProjectRepository({ indexedDBImpl: fakeIdb });
  assert.equal(fallbackReason, null);
  assert.equal(repo1.isPersistent, true);

  const pA = await repo1.create({
    name: 'Projeto A',
    snapshot: {
      fromText: '004636-1',
      toText: '7891242457058',
      resizeConfig: { enabled: true, mode: 'pad', width: 800, height: 800, format: 'image/jpeg', quality: 90 },
    },
  });

  await new Promise((r) => setTimeout(r, 15));
  const pB = await repo1.create({
    name: 'Projeto B',
    snapshot: {
      fromText: 'AAA\nBBB',
      toText: '111\n222',
      resizeConfig: { enabled: true, mode: 'fit', width: 1200, height: 1200, format: 'image/webp', quality: 85 },
      viewMode: 'grid',
    },
  });

  // Defensive clone & isolation check
  pA.name = 'CORROMPIDO';
  pA.resizeConfig.width = 1;
  const loadedA = await repo1.get(pA.id);
  const loadedB = await repo1.get(pB.id);
  assert.equal(loadedA.name, 'Projeto A');
  assert.equal(loadedA.resizeConfig.width, 800);
  assert.equal(loadedB.rulesCount, 2);
  assert.equal(loadedB.viewMode, 'grid');

  // Save active project & draft state
  await repo1.saveAppState({
    activeProjectId: pA.id,
    isDirty: true,
    draftSnapshot: { fromText: '004636-1\nNOVO', toText: '7891242457058\n999' },
  });

  // Simulate F5 by closing handle and reopening fresh repository against the same DB
  repo1.close();
  const { repository: repo2 } = await createProjectRepository({ indexedDBImpl: fakeIdb });
  const listAfterReload = await repo2.list();
  assert.deepEqual(listAfterReload.map((p) => p.name), ['Projeto B', 'Projeto A']);

  const stateAfterReload = await repo2.getAppState();
  assert.equal(stateAfterReload.activeProjectId, pA.id);
  assert.equal(stateAfterReload.isDirty, true);
  assert.equal(stateAfterReload.draftSnapshot.rulesCount, 2);

  // Update, rename, duplicate & atomic remove (clears activeProjectId)
  const updatedA = await repo2.update(pA.id, { fromText: '004636-1\n004637-0', toText: '7891242457058\n7891242457041' });
  assert.equal(updatedA.rulesCount, 2);
  // Projeto B must remain completely untouched
  assert.equal((await repo2.get(pB.id)).fromText, 'AAA\nBBB');

  const renamedA = await repo2.rename(pA.id, 'Projeto A Renomeado');
  assert.equal(renamedA.name, 'Projeto A Renomeado');

  const dup = await repo2.duplicate(pA.id);
  assert.equal(dup.name, 'Projeto A Renomeado (cópia)');

  assert.equal(await repo2.remove(pA.id), true);
  const stateAfterDelete = await repo2.getAppState();
  assert.equal(stateAfterDelete.activeProjectId, null);
  assert.equal(stateAfterDelete.isDirty, false);

  await repo2.clear();
  assert.deepEqual(await repo2.list(), []);
  repo2.close();
});

test('Schema migration v1 -> v2 creates name index and migrates legacy records cleanly without data loss', async () => {
  const fakeIdb = createFakeIndexedDB();

  // Seed a v1 database with a legacy project containing deprecated imageCountSnapshot
  const v1Db = await openEditorDb({ dbName: DB_NAME, version: 1, indexedDBImpl: fakeIdb });
  const v1ProjectsStore = fakeIdb.databases.get(DB_NAME).stores.get(STORE_PROJECTS);
  assert.equal(v1ProjectsStore.indexes.has('updatedAt'), true);
  assert.equal(v1ProjectsStore.indexes.has('name'), false);

  v1ProjectsStore.data.set('legacy-1', {
    id: 'legacy-1',
    name: 'Projeto Legado v1',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    fromText: '004636-1',
    toText: '7891242457058',
    imageCountSnapshot: 99,
    resizeConfig: { enabled: true, mode: 'pad', width: 500, height: 500, format: 'image/png', quality: 92 },
  });
  v1Db.close();

  // Upgrade to v2
  const v2Db = await openEditorDb({ dbName: DB_NAME, version: DB_VERSION, indexedDBImpl: fakeIdb });
  assert.equal(v2Db.version, 2);
  assert.equal(fakeIdb.databases.get(DB_NAME).stores.get(STORE_PROJECTS).indexes.has('name'), true);
  assert.equal(v2Db.objectStoreNames.contains(STORE_APP_STATE), true);

  const repo = new IndexedDbProjectRepository(v2Db);
  const migrated = await repo.get('legacy-1');
  assert.equal(migrated.name, 'Projeto Legado v1');
  assert.equal(migrated.schemaVersion, PROJECT_SCHEMA_VERSION);
  assert.equal(migrated.rulesCount, 1);
  assert.equal(migrated.resizeConfig.width, 500);
  assert.equal('imageCountSnapshot' in migrated, false);
  repo.close();
});

test('Validation rejects invalid data before write and QuotaExceededError preserves previously saved records', async () => {
  const fakeIdb = createFakeIndexedDB();
  const { repository: repo } = await createProjectRepository({ indexedDBImpl: fakeIdb });

  const healthy = await repo.create({ name: 'Projeto Saudável', snapshot: { fromText: 'A', toText: 'B' } });

  // Invalid inputs rejected with typed StorageError('INVALID_DATA')
  await assert.rejects(
    () => repo.create({ name: '   ' }),
    (err) => err instanceof StorageError && err.code === 'INVALID_DATA'
  );
  await assert.rejects(
    () => repo.create({ name: 'Ok', snapshot: null }),
    (err) => err instanceof StorageError && err.code === 'INVALID_DATA'
  );
  await assert.rejects(
    () => repo.saveAppState('not-an-object'),
    (err) => err instanceof StorageError && err.code === 'INVALID_DATA'
  );

  // Simulate QuotaExceededError on next write
  const quotaErr = new Error('Quota exceeded');
  quotaErr.name = 'QuotaExceededError';
  fakeIdb.faults.failNextWriteWith = quotaErr;

  await assert.rejects(
    () => repo.create({ name: 'Projeto Grande', snapshot: { fromText: 'X', toText: 'Y' } }),
    (err) => err instanceof StorageError && err.code === 'QUOTA_EXCEEDED'
  );

  // Previously saved project must remain intact
  const stillThere = await repo.get(healthy.id);
  assert.equal(stillThere.name, 'Projeto Saudável');
  assert.equal((await repo.list()).length, 1);

  // Simulate read failure -> TRANSACTION_FAILED
  fakeIdb.faults.failNextReadWith = new Error('Disk I/O error');
  await assert.rejects(
    () => repo.list(),
    (err) => err instanceof StorageError && err.code === 'TRANSACTION_FAILED'
  );

  repo.close();
});

test('Unavailable or blocked IndexedDB falls back safely to MemoryProjectRepository and estimateStorageUsage works', async () => {
  // 1. Missing indexedDB
  const resMissing = await createProjectRepository({ indexedDBImpl: null });
  assert.equal(resMissing.repository.isPersistent, false);
  assert.equal(resMissing.fallbackReason.code, 'UNAVAILABLE');

  // 2. SecurityError thrown synchronously on open (e.g. restricted private tab)
  const fakeIdb = createFakeIndexedDB();
  const secErr = new Error('Access denied');
  secErr.name = 'SecurityError';
  fakeIdb.faults.throwSyncOnOpen = secErr;

  const resBlocked = await createProjectRepository({ indexedDBImpl: fakeIdb });
  assert.equal(resBlocked.repository.isPersistent, false);
  assert.equal(resBlocked.fallbackReason.code, 'UNAVAILABLE');

  // Fallback memory repo remains fully functional
  const p = await resBlocked.repository.create({ name: 'Fallback OK' });
  assert.equal((await resBlocked.repository.get(p.id)).name, 'Fallback OK');

  // Storage usage helper
  const est = await estimateStorageUsage({ estimate: async () => ({ usage: 1024, quota: 102400 }) });
  assert.deepEqual(est, { usage: 1024, quota: 102400, percent: 1 });
  assert.equal(await estimateStorageUsage(null), null);
});
