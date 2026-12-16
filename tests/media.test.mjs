import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMediaExecutor} from '../src/cloud/media-queue.js';
import {mediaPath,photoHash,createMediaTransport} from '../src/cloud/media.js';
const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII=', 'base64')], {type:'image/png'});
const workspaceId='00000000-0000-4000-8000-000000000001',userId='00000000-0000-4000-8000-000000000002',productId='00000000-0000-4000-8000-000000000003';
test('content address is scoped and rejects traversal',async()=>{
 const hash=await photoHash(new Blob(['abc']));
 assert.equal(hash,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
 assert.equal(mediaPath(workspaceId,productId,'original',hash,'image/png'),workspaceId+'/products/'+productId+'/original/'+hash+'.png');
 assert.throws(()=>mediaPath(workspaceId,'../x','original',hash,'image/png'));
});
test('upload never upserts and download checks hash',async()=>{
 const blob=png;
 const t=createMediaTransport({origin:'https://example.test',key:'public'},{userId,workspaceId},()=> 'token',async(url,opts)=>{
 if(opts.method==='POST'){assert.equal(opts.headers['x-upsert'],'false');return {ok:true};}
 return {ok:true,blob:async()=>new Blob(['bad'])};
 });
 const asset=await t.uploadObject(productId,'original',blob);
 await assert.rejects(t.download(asset),/Integridade/);
});

test('metadata retry confirms existing matching asset without overwrite',async()=>{
 const blob=png;
 let body;
 const t=createMediaTransport({origin:'https://example.test',key:'public'},{userId,workspaceId},()=> 'token',async(url,opts)=>{
 if(url.includes('/storage/'))return {ok:true};
 if(opts.method==='POST'){body=JSON.parse(opts.body);return {ok:false,status:409};}
 return {ok:true,json:async()=>[{...body,id:productId,version_number:1,deleted_at:null}]};
 });
 const asset=await t.uploadObject(productId,'original',blob);
 const row=await t.registerAsset(asset,{fileName:'foto.png'});
 assert.equal(row.storage_path,asset.storage_path);assert.equal(row.version_number,1);
 await assert.rejects(t.registerAsset(asset,{fileName:'../foto.png'}));
});

test('upload rejects a file with a forged image MIME before contacting Storage', async () => {
 const transport = createMediaTransport(
   {origin:'https://example.test',key:'public'}, {userId,workspaceId}, () => 'token',
   async () => assert.fail('invalid files must not be uploaded')
 );
 const disguised = new Blob(['<html></html>'], {type:'image/png'});
 await assert.rejects(transport.uploadObject(productId,'original',disguised), /formato declarado/);
});

test('a queued upload recovers its existing object and confirms metadata before removing the job', async () => {
 const hash = await photoHash(png);
 const id = mediaPath(workspaceId, productId, 'original', hash, png.type);
 const jobs = [{id, hash, productId, role:'original', blob:png, fileName:'renomeada.png', version:1}];
 let stored = false;
 let lookupResult = 'missing';
 let reads = 0;
 const transport = createMediaTransport(
   {origin:'https://example.test',key:'public'}, {userId,workspaceId}, () => 'token',
   async (url, options) => {
     if (url.includes('/storage/')) {
       if (options.method === 'GET') {
         reads++;
         return {ok:true, blob:async () => png};
       }
       if (stored) return {ok:false,status:409};
       stored = true;
       return {ok:true};
     }
     if (options.method === 'POST') {
       const row = {...JSON.parse(options.body), id:productId, deleted_at:null, version_number:0};
       return {ok:true,json:async () => [row]};
     }
     const row = {
       id:productId, workspace_id:workspaceId, product_id:productId, asset_role:'original',
       mime_type:png.type, size_bytes:png.size, sha256_hash:hash, storage_path:id,
       file_name:'original.png', version_number:1, parent_asset_id:null, deleted_at:null
     };
     return {ok:true,json:async () => lookupResult === 'missing' ? [] : [row]};
   }
 );
 const executor = createMediaExecutor({
   list:async () => jobs,
   remove:async jobId => { assert.equal(jobId,id); jobs.pop(); }
 }, transport);
 assert.equal((await executor.run())[0].status,'pending');
 assert.equal(jobs.length,1);
 assert.equal(reads,0);
 lookupResult = 'confirmed';
 assert.equal((await executor.run())[0].status,'confirmed');
 assert.equal(reads,1);
 assert.equal(jobs.length,0);
});
