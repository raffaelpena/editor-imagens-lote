import {syncScope} from './sync-model.js';
import {mediaPath,photoHash} from './media.js';
export function scopedMediaQueue(db,userId,workspaceId){
 const scope=syncScope(userId,workspaceId);
 function tx(mode,op){
  return new Promise((resolve,reject)=>{
   const t=db.transaction('mediaJobs',mode);let value;
   t.oncomplete=()=>resolve(value);t.onabort=()=>reject(t.error||Error('Transação cancelada'));
   try{const req=op(t.objectStore('mediaJobs'));req.onsuccess=()=>{value=req.result;};}catch(e){t.abort();reject(e);}
  });
 }
 return {
  async stage(productId,role,blob,fileName,{version=1,parentId=null}={}){
   if(!(blob instanceof Blob)||blob.size<1||blob.size>10*1024*1024)throw Error('Foto inválida');
   if(typeof fileName!=='string'||!fileName.trim()||fileName.length>255||/[\\/\x00-\x1f]/.test(fileName)||!Number.isSafeInteger(version)||version<1||(parentId!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parentId)))throw Error('Metadados inválidos');
   const hash=await photoHash(blob);
   const id=mediaPath(workspaceId,productId,role,hash,blob.type);
   await tx('readwrite',s=>s.add({scope,id,productId,role,blob,fileName,version,parentId,hash,createdAt:Date.now()}));
   return id;
  },
  list:()=>tx('readonly',s=>s.index('scope').getAll(scope)),
  remove:id=>tx('readwrite',s=>s.delete([scope,id]))
 };
}
export function createMediaExecutor(queue,transport){
 let running=false,closed=false;
 return {
  close(){closed=true;transport.close();},
  async run(){
   if(closed||running)throw Error('Executor indisponível');
   running=true;const results=[];
   try{
    for(const job of await queue.list()){
     if(closed)break;
     try{
      if(await photoHash(job.blob)!==job.hash)throw Error('Integridade local inválida');
      if(closed)break;
      const asset=await transport.uploadObject(job.productId,job.role,job.blob);
      if(closed)break;
      if(asset.storage_path!==job.id||asset.sha256_hash!==job.hash)throw Error('Objeto divergente');
      await transport.registerAsset(asset,{fileName:job.fileName,version:job.version,parentId:job.parentId});
      if(closed)break;
      await queue.remove(job.id);results.push({id:job.id,status:'confirmed'});
     }catch{results.push({id:job.id,status:'pending'});}
    }
    return results;
   }finally{running=false;}
  }
 };
}
