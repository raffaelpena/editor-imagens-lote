import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMediaExecutor} from '../src/cloud/media-queue.js';
import {photoHash} from '../src/cloud/media.js';
test('metadata failure retains photo for retry',async()=>{
 const blob=new Blob(['abc']);const hash=await photoHash(blob);
 const job={id:'path',blob,hash,productId:'p',role:'original',fileName:'a.png',version:1};
 let removed=0,fail=true;
 const e=createMediaExecutor({list:async()=>[job],remove:async()=>removed++},{
 uploadObject:async()=>({storage_path:'path',sha256_hash:hash}),
 registerAsset:async()=>{if(fail)throw Error('network');}
 });
 assert.equal((await e.run())[0].status,'pending');assert.equal(removed,0);
 fail=false;assert.equal((await e.run())[0].status,'confirmed');assert.equal(removed,1);
});
