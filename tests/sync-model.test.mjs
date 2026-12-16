import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcile,syncScope} from '../src/cloud/sync-model.js';
test('first sync never overwrites divergent data',()=>{
 assert.equal(reconcile({a:1},{a:2},undefined),'conflict');
 assert.equal(reconcile({a:1},null,undefined),'push');
 assert.equal(reconcile(null,{a:1},undefined),'pull');
});
test('three way reconciliation',()=>{
 assert.equal(reconcile(2,1,1),'push');
 assert.equal(reconcile(1,2,1),'pull');
 assert.equal(reconcile(2,3,1),'conflict');
 assert.equal(reconcile(2,2,1),'unchanged');
 assert.equal(reconcile(null,2,1),'conflict');
});
test('scope requires both identities',()=>{
 const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
 assert.notEqual(syncScope(a,b),syncScope(b,a));
 assert.throws(()=>syncScope(a,''));
});
