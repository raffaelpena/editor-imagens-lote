import {syncScope} from './sync-model.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/bmp':'bmp'};
export async function photoHash(blob){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
}
export function mediaPath(workspaceId,productId,role,hash,mime){
  if(!uuid.test(workspaceId)||!uuid.test(productId)||!['original','processed','thumbs'].includes(role)||!/^[a-f0-9]{64}$/.test(hash)||!Object.hasOwn(extensions,mime))throw Error('Foto inválida');
  return workspaceId+'/products/'+productId+'/'+role+'/'+hash+'.'+extensions[mime];
}
export function createMediaTransport(config,identity,getToken,request=fetch){
  const {userId,workspaceId}=identity;syncScope(userId,workspaceId);
  const controller=new AbortController();
  async function send(path,method='GET',body,headers={}){
    const token=await getToken();
    if(!token||controller.signal.aborted)throw Error('Sessão encerrada');
    const response=await request(config.origin+path,{method,body,headers:{apikey:config.key,Authorization:'Bearer '+token,...headers},cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)])});
    if(controller.signal.aborted)throw Error('Sessão encerrada');
    if(!response.ok)throw Object.assign(Error('Falha na transferência'),{status:response.status});
    return response;
  }
  function pathFor(asset){
    if(asset.workspace_id!==workspaceId)throw Error('Espaço inválido');
    const path=mediaPath(workspaceId,asset.product_id,asset.asset_role,asset.sha256_hash,asset.mime_type);
    if(asset.storage_path!==path)throw Error('Caminho inválido');
    return path;
  }
  async function download(asset){
    const path=pathFor(asset);
    const response=await send('/storage/v1/object/authenticated/product-media/'+path);
    const blob=await response.blob();
    if(controller.signal.aborted||blob.size!==Number(asset.size_bytes)||await photoHash(blob)!==asset.sha256_hash)throw Error('Integridade da foto inválida');
    return blob;
  }
  return {
    download,
    async uploadObject(productId,role,blob){
      if(!(blob instanceof Blob)||blob.size<1||blob.size>10*1024*1024)throw Error('Foto deve ter até 10 MiB');
      const hash=await photoHash(blob);
      const path=mediaPath(workspaceId,productId,role,hash,blob.type);
      const asset={workspace_id:workspaceId,product_id:productId,asset_role:role,sha256_hash:hash,mime_type:blob.type,size_bytes:blob.size,storage_path:path};
      try{await send('/storage/v1/object/product-media/'+path,'POST',blob,{'Content-Type':blob.type,'x-upsert':'false'});}
      catch(error){await download(asset).catch(()=>{throw error;});}
      // Object transfer only; metadata registration is a separate operation.
      return asset;
    },
    close:()=>controller.abort()
  };
}
