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
            // Creation and deletion are intentionally not supported in this first executor.
            if(job.expectedVersion<1) throw Error('Criação pendente de suporte');
            await transport.update(job.entity,id,job.expectedVersion,patch);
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
