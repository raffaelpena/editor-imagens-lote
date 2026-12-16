import { syncScope } from './sync-model.js';

// Separate database: no credentials, no automatic adoption of existing local records.
export function openSyncQueue(factory = indexedDB) {
  return new Promise((resolve,reject)=>{
    const req = factory.open('EditorImagensSync',3);
    let settled=false;
    req.onupgradeneeded=event=>{
      const db=req.result;
      if(event.oldVersion<1) db.createObjectStore('jobs',{keyPath:['scope','id']}).createIndex('scope','scope');
      if(event.oldVersion<3) db.createObjectStore('mediaJobs',{keyPath:['scope','id']}).createIndex('scope','scope');
      if(event.oldVersion<2) db.createObjectStore('records',{keyPath:['scope','entity','id']}).createIndex('scope','scope');
    };
    req.onblocked=()=>{settled=true;reject(Error('Banco de sincronização bloqueado'));};
    req.onerror=()=>{settled=true;reject(req.error);};
    req.onsuccess=()=>{
      const db=req.result;
      if(settled){db.close();return;}
      settled=true;
      db.onversionchange=()=>db.close();
      resolve(db);
    };
  });
}
export function scopedQueue(db,userId,workspaceId) {
  const scope=syncScope(userId,workspaceId);
  function tx(mode,operation) {
    return new Promise((resolve,reject)=>{
      const t=db.transaction('jobs',mode);
      let result;
      t.oncomplete=()=>resolve(result);
      t.onabort=()=>reject(t.error || Error('Transação cancelada'));
      try {
        const req=operation(t.objectStore('jobs'));
        req.onsuccess=()=>{result=req.result;};
      } catch(e){t.abort();reject(e);}
    });
  }
  return {
    async enqueue({id,entity,recordId,expectedVersion}) {
      if(!['projects','products'].includes(entity) || !id || !recordId ||
         !Number.isInteger(expectedVersion) || expectedVersion<0) throw Error('Operação inválida');
      // Store only an explicit reference; payload must be resolved from account-owned storage.
      await tx('readwrite',s=>s.add({scope,id,entity,recordId,expectedVersion,createdAt:Date.now()}));
    },
    list:()=>tx('readonly',s=>s.index('scope').getAll(scope)),
    remove:id=>tx('readwrite',s=>s.delete([scope,id])),
  };
}
