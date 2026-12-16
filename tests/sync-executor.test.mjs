import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSyncExecutor} from '../src/cloud/sync-executor.js';
const job={id:'a',entity:'products',recordId:'p',expectedVersion:1,payload:{id:'p',name:'P'},createdAt:1};
test('confirmed write removes only its job',async()=>{
 const removed=[];
 const e=createSyncExecutor({list:async()=>[job],remove:async id=>removed.push(id)},{update:async(...args)=>assert.deepEqual(args,['products','p',1,{name:'P'}])});
 assert.deepEqual(await e.run(),[{id:'a',status:'confirmed'}]);assert.deepEqual(removed,['a']);
});
test('failure retains job and blocks dependent operations',async()=>{
 const e=createSyncExecutor({list:async()=>[job,{...job,id:'b',createdAt:2}],remove:async()=>assert.fail('must retain')},{update:async()=>{throw Error('network')}});
 assert.deepEqual(await e.run(),[{id:'a',status:'pending'},{id:'b',status:'blocked'}]);
});
test('legacy and unsupported create jobs remain pending',async()=>{
 const e=createSyncExecutor({list:async()=>[{...job,payload:undefined},{...job,id:'b',recordId:'q',payload:{id:'q'},expectedVersion:0}],remove:async()=>assert.fail()},{update:async()=>assert.fail()});
 assert.equal((await e.run()).filter(x=>x.status==='pending').length,2);
});

test('lost create response is reconciled by stable id and matching version',async()=>{
 const removed=[];
 const e=createSyncExecutor({list:async()=>[{...job,expectedVersion:0}],remove:async id=>removed.push(id)},{
 create:async()=>{throw Error('lost response')},read:async()=>[{id:'p',name:'P',version:1,deleted_at:null}]
 });
 assert.equal((await e.run())[0].status,'confirmed');assert.deepEqual(removed,['a']);
});
test('divergent remote data stays pending',async()=>{
 const e=createSyncExecutor({list:async()=>[job],remove:async()=>assert.fail()},{
 update:async()=>{throw Error('conflict')},read:async()=>[{id:'p',name:'Other',version:2}]
 });
 assert.equal((await e.run())[0].status,'pending');
});
