import {syncScope} from './sync-model.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields={projects:['name','snapshot'],products:['name','supplier','primary_gtin','primary_sig_code','notes']};
export function createSyncTransport(config,identity,getToken,request=fetch) {
  const {userId,workspaceId}=identity;
  syncScope(userId,workspaceId);
  const controller=new AbortController();
  async function send(entity,query,method='GET',body) {
    if(!Object.hasOwn(fields,entity)) throw Error('Entidade inválida');
    if(controller.signal.aborted) throw Error('Sessão encerrada');
    const token=await getToken();
    if(!token || controller.signal.aborted) throw Error('Sessão encerrada');
    const response=await request(config.origin+'/rest/v1/'+entity+'?'+query,{
      method,headers:{apikey:config.key,Authorization:'Bearer '+token,'Content-Type':'application/json',Prefer:'return=representation'},
      body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])
    });
    if(!response.ok) throw Object.assign(Error('Falha de sincronização'),{status:response.status});
    const result=await response.json();
    if(controller.signal.aborted)throw Error('Sessão encerrada');
    return result;
  }
  function filter(id) {
    if(!uuid.test(id)) throw Error('ID inválido');
    return 'workspace_id=eq.'+workspaceId+'&id=eq.'+id;
  }
  return {
    read:(entity,id)=>send(entity,filter(id)),
    list(entity,offset=0){
      if(!Number.isSafeInteger(offset)||offset<0) throw Error('Página inválida');
      return send(entity,'workspace_id=eq.'+workspaceId+'&deleted_at=is.null&order=id.asc&limit=50&offset='+offset);
    },
    async create(entity,id,patch) {
      filter(id);
      if(!Object.hasOwn(fields,entity)||!Object.keys(patch).length||Object.keys(patch).some(k=>!fields[entity].includes(k))) throw Error('Campos inválidos');
      const rows=await send(entity,'','POST',{...patch,id,workspace_id:workspaceId});
      if(!Array.isArray(rows)||rows.length!==1) throw Error('Criação não confirmada');
      return rows[0];
    },
    async update(entity,id,version,patch) {
      if(!Number.isInteger(version)||version<1||!Object.hasOwn(fields,entity)) throw Error('Versão ou entidade inválida');
      const keys=Object.keys(patch);
      if(!keys.length||keys.some(k=>!fields[entity].includes(k))) throw Error('Campos inválidos');
      const rows=await send(entity,filter(id)+'&deleted_at=is.null&version=eq.'+version,'PATCH',patch);
      if(!Array.isArray(rows)||rows.length!==1) throw Error('Conflito ou registro indisponível');
      return rows[0];
    },
    close:()=>controller.abort()
  };
}
