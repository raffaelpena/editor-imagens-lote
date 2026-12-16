import {syncScope} from './sync-model.js';
import {normalizeProjectSnapshot,validateProjectName} from '../core/projects.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function normalizeSyncRecord(entity,id,data) {
  if(!uuid.test(id)||!data||typeof data!=='object'||Array.isArray(data)) throw Error('Registro inválido');
  if(entity==='projects'){
    const name=validateProjectName(data.name);
    if(!name.valid) throw Error(name.error);
    return {id,name:name.name,snapshot:normalizeProjectSnapshot(data.snapshot)};
  }
  if(entity==='products'){
    if(typeof data.name!=='string'||!data.name.trim()) throw Error('Nome inválido');
    const result={id,name:data.name.trim()};
    for(const key of ['supplier','primary_gtin','primary_sig_code','notes']){
      if(data[key]!=null && typeof data[key]!=='string') throw Error('Campo inválido');
      result[key]=data[key]??null;
    }
    return result;
  }
  throw Error('Entidade inválida');
}
// Logical isolation only: IndexedDB is not encrypted or isolated from other scripts on this origin.
export function scopedRecords(db,userId,workspaceId){
  const scope=syncScope(userId,workspaceId);
  let closed=false;
  function tx(stores,mode,operation){
    if(closed) return Promise.reject(Error('Sessão encerrada'));
    return new Promise((resolve,reject)=>{
      const t=db.transaction(stores,mode);
      let result;
      t.oncomplete=()=>resolve(result);
      t.onabort=()=>reject(t.error||Error('Transação cancelada'));
      try{operation(t,value=>{result=value;});}catch(e){t.abort();reject(e);}
    });
  }
  return {
    // Explicit staging only. Record and job are committed together, never automatically uploaded.
    stage(entity,id,data,expectedVersion,jobId){
      if(!uuid.test(jobId)||!Number.isInteger(expectedVersion)||expectedVersion<0) throw Error('Operação inválida');
      const payload=normalizeSyncRecord(entity,id,data);
      return tx(['records','jobs'],'readwrite',t=>{
        t.objectStore('records').put({scope,entity,id,payload,expectedVersion});
        t.objectStore('jobs').add({scope,id:jobId,entity,recordId:id,expectedVersion,payload,createdAt:Date.now()});
      });
    },
    importRemote(entity,row){
      if(row.workspace_id!==workspaceId||row.deleted_at||!Number.isInteger(row.version)||row.version<1) throw Error('Registro remoto inválido');
      const payload=normalizeSyncRecord(entity,row.id,row);
      // Never overwrite a staged or previously imported record.
      return tx(['records'],'readwrite',t=>{
        t.objectStore('records').add({scope,entity,id:row.id,payload,expectedVersion:row.version,source:'remote'});
      });
    },
    get(entity,id){return tx(['records'],'readonly',(t,done)=>{
      const req=t.objectStore('records').get([scope,entity,id]);req.onsuccess=()=>done(req.result??null);
    });},
    list(){return tx(['records'],'readonly',(t,done)=>{
      const req=t.objectStore('records').index('scope').getAll(scope);req.onsuccess=()=>done(req.result);
    });},
    close(){closed=true;}
  };
}
