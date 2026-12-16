function sameValue(a,b){
  if(a===b) return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b)) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&sameValue(a[k],b[k]));
}
// Explicit execution only. No background retry or implicit conflict resolution.
export function createSyncExecutor(queue,transport){
  let running=false,closed=false;
  return {
    close(){closed=true;transport.close();},
    async run(){
      if(closed||running) throw Error('Executor indisponível');
      running=true;
      const results=[];
      try{
        const jobs=await queue.list();
        jobs.sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
        const blocked=new Set();
        for(const job of jobs){
          if(closed) break;
          const key=job.entity+':'+job.recordId;
          if(blocked.has(key)){results.push({id:job.id,status:'blocked'});continue;}
          try{
            if(!job.payload||job.payload.id!==job.recordId) throw Error('Operação antiga sem snapshot; revisão necessária');
            const {id,...patch}=job.payload;
            if(!Number.isInteger(job.expectedVersion)||job.expectedVersion<0) throw Error('Versão inválida');
            try {
              if(job.expectedVersion===0) await transport.create(job.entity,id,patch);
              else await transport.update(job.entity,id,job.expectedVersion,patch);
            } catch(error) {
              // Confirm desired state after ambiguous response; never overwrite on conflict.
              if(closed || typeof transport.read!=='function') throw error;
              const rows=await transport.read(job.entity,id);
              const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
              const version=job.expectedVersion===0?1:job.expectedVersion+1;
              if(!row||row.id!==id||row.deleted_at||row.version!==version||
                !Object.keys(patch).every(k=>sameValue(row[k],patch[k]))) throw error;
            }
            if(closed) break;
            await queue.remove(job.id);
            results.push({id:job.id,status:'confirmed'});
          }catch{
            blocked.add(key);
            results.push({id:job.id,status:'pending'});
          }
        }
        return results;
      }finally{running=false;}
    }
  };
}
