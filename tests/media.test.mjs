import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mediaPath,photoHash,createMediaTransport} from '../src/cloud/media.js';
const workspaceId='00000000-0000-4000-8000-000000000001',userId='00000000-0000-4000-8000-000000000002',productId='00000000-0000-4000-8000-000000000003';
test('content address is scoped and rejects traversal',async()=>{
 const hash=await photoHash(new Blob(['abc']));
 assert.equal(hash,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
 assert.equal(mediaPath(workspaceId,productId,'original',hash,'image/png'),workspaceId+'/products/'+productId+'/original/'+hash+'.png');
 assert.throws(()=>mediaPath(workspaceId,'../x','original',hash,'image/png'));
});
test('upload never upserts and download checks hash',async()=>{
 const blob=new Blob(['abc'],{type:'image/png'});
 const t=createMediaTransport({origin:'https://example.test',key:'public'},{userId,workspaceId},()=> 'token',async(url,opts)=>{
 if(opts.method==='POST'){assert.equal(opts.headers['x-upsert'],'false');return {ok:true};}
 return {ok:true,blob:async()=>new Blob(['bad'])};
 });
 const asset=await t.uploadObject(productId,'original',blob);
 await assert.rejects(t.download(asset),/Integridade/);
});
