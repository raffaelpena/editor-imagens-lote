import {syncScope} from './sync-model.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/bmp':'bmp'};
export async function validatePhoto(blob) {
  if (!(blob instanceof Blob) || blob.size < 1 || blob.size > 10 * 1024 * 1024) {
    throw Error('A foto deve ter entre 1 byte e 10 MiB');
  }
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const startsWith = (...signature) => signature.every((byte, i) => bytes[i] === byte);
  const header = String.fromCharCode(...bytes);
  const signatures = {
    'image/jpeg': startsWith(0xff, 0xd8, 0xff),
    'image/png': startsWith(137, 80, 78, 71, 13, 10, 26, 10),
    'image/gif': header.startsWith('GIF87a') || header.startsWith('GIF89a'),
    'image/bmp': bytes.length >= 14 && header.startsWith('BM'),
    'image/webp': header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP'
      && ['VP8 ', 'VP8L', 'VP8X'].includes(header.slice(12, 16)),
  };
  if (!Object.hasOwn(signatures, blob.type) || !signatures[blob.type]) {
    throw Error('O conteúdo da foto não corresponde ao formato declarado');
  }
}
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
    async listAssets(productId,offset=0){
      if(!uuid.test(productId)||!Number.isSafeInteger(offset)||offset<0)throw Error('Consulta inválida');
      const response=await send('/rest/v1/product_assets?workspace_id=eq.'+workspaceId+'&product_id=eq.'+productId+'&deleted_at=is.null&order=id.asc&limit=50&offset='+offset);
      return response.json();
    },
    async listOrphans(productId, afterPath = '') {
      if (!uuid.test(productId)) throw Error('Produto inválido');
      const response = await send('/rest/v1/rpc/editor_orphan_photos', 'POST',
        JSON.stringify({space:workspaceId, product:productId, after_path:afterPath}),
        {'Content-Type':'application/json'});
      return response.json();
    },
    async recoverOrphan(productId, path) {
      const [role, filename] = path.split('/').slice(3);
      const [hash, extension] = (filename || '').split('.');
      const mime = Object.keys(extensions).find(type => extensions[type] === extension);
      if (mediaPath(workspaceId, productId, role, hash, mime) !== path) throw Error('Caminho inválido');
      const response = await send('/storage/v1/object/authenticated/product-media/' + path);
      const limit = 10 * 1024 * 1024;
      if (Number(response.headers.get('Content-Length')) > limit) throw Error('Foto excede 10 MiB');
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const {done, value} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) {
            await reader.cancel();
            throw Error('Foto excede 10 MiB');
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const blob = new Blob(chunks, {type:mime});
      await validatePhoto(blob);
      if (await photoHash(blob) !== hash) throw Error('Integridade da foto inválida');
      return this.registerAsset({
        workspace_id:workspaceId, product_id:productId, asset_role:role,
        storage_path:path, mime_type:mime, sha256_hash:hash, size_bytes:blob.size
      }, {fileName:filename});
    },
    async registerAsset(asset,{fileName,parentId=null}={}){
      const path=pathFor(asset);
      if(typeof fileName!=='string'||!fileName.trim()||fileName.length>255||/[\\/\x00-\x1f]/.test(fileName)||(parentId!==null&&!uuid.test(parentId)))throw Error('Metadados inválidos');
      const body={workspace_id:workspaceId,product_id:asset.product_id,asset_role:asset.asset_role,sha256_hash:asset.sha256_hash,mime_type:asset.mime_type,size_bytes:asset.size_bytes,storage_path:path,file_name:fileName,parent_asset_id:parentId};
      function confirmAsset(rows) {
        const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
        if (!row || !uuid.test(row.id) || row.deleted_at !== null ||
            !Number.isSafeInteger(row.version_number) || row.version_number < 1 ||
            !Object.keys(body).every(key => key === 'file_name' || row[key] === body[key])) {
          throw Error('Registro da foto não confirmado');
        }
        return row;
      }
      try {
        const response = await send('/rest/v1/product_assets', 'POST', JSON.stringify(body), {
          'Content-Type': 'application/json', Prefer: 'return=representation'
        });
        return confirmAsset(await response.json());
      } catch {
        // The path identifies the bytes. A retry may use a different local filename.
        const response = await send('/rest/v1/product_assets?workspace_id=eq.' + workspaceId +
          '&storage_path=eq.' + encodeURIComponent(path) + '&deleted_at=is.null');
        return confirmAsset(await response.json());
      }
    },
    async uploadObject(productId,role,blob){
      await validatePhoto(blob);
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
