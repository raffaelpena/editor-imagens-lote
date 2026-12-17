import { checkConflicts, previousKeys } from './model.js';

// Separado de EditorImagensDB para manter o ciclo de vida dos projetos independente.
export function openCatalog() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('EditorImagensCatalog', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('products', { keyPath: 'id' });
      db.createObjectStore('photos', { keyPath: 'id' }).createIndex('product', 'productId');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function transaction(db, stores, mode, callback) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result, reason;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(reason || tx.error);
    callback(tx, value => { result = value; }, error => { reason = error; tx.abort(); });
  });
}

export function listProducts(db) {
  return transaction(db, ['products'], 'readonly', (tx, done) => {
    const req = tx.objectStore('products').getAll();
    req.onsuccess = () => done(req.result);
  });
}

export function saveProducts(db, entries, editing = false, allowDuplicate = false, photos = []) {
  return transaction(db, photos.length ? ['products', 'photos'] : ['products'], 'readwrite', (tx, done, fail) => {
    const store = tx.objectStore('products');
    const req = store.getAll();
    req.onsuccess = () => {
      try {
        const others = req.result.filter(p => !editing || p.id !== entries[0].id);
        if (editing && others.length === req.result.length) throw Error('Produto excluído em outra aba.');
        const previous = editing && req.result.find(p => p.id === entries[0].id);
        if (!allowDuplicate) checkConflicts(others, entries, previousKeys(previous));
        for (const entry of entries) editing ? store.put(entry) : store.add(entry);
        for (const file of photos) tx.objectStore('photos').add({
          id: crypto.randomUUID(), productId: entries[0].id, created: Date.now(), file, kind: 'Original',
        });
      } catch (error) { fail(error); }
    };
  });
}

export function removeProduct(db, id) {
  return transaction(db, ['products', 'photos'], 'readwrite', tx => {
    tx.objectStore('products').delete(id);
    const req = tx.objectStore('photos').index('product').openCursor(id);
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) { cursor.delete(); cursor.continue(); }
    };
  });
}

export function addPhotos(db, productId, photos) {
  return transaction(db, ['products', 'photos'], 'readwrite', (tx, done, fail) => {
    const req = tx.objectStore('products').getKey(productId);
    req.onsuccess = () => {
      if (!req.result) return fail(Error('Produto excluído. Atualize o catálogo.'));
      for (const photo of photos) tx.objectStore('photos').add({
        id: crypto.randomUUID(), productId, created: Date.now(), ...photo,
      });
    };
  });
}

export function getPhotos(db, id) {
  return transaction(db, ['photos'], 'readonly', (tx, done) => {
    const req = tx.objectStore('photos').index('product').getAll(id);
    req.onsuccess = () => done(req.result.sort((a, b) => b.created - a.created));
  });
}

export function removePhoto(db, id) {
  return transaction(db, ['photos'], 'readwrite', tx => tx.objectStore('photos').delete(id));
}
