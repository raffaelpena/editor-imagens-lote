import {test} from 'node:test';
import assert from 'node:assert/strict';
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
 return {ok:true,json:async()=>[{...body,id:productId}]};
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
