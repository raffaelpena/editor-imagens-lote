import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSyncTransport} from '../src/cloud/sync-transport.js';
const userId='00000000-0000-4000-8000-000000000001',workspaceId='00000000-0000-4000-8000-000000000002';
const config={origin:'https://example.supabase.co',key:'public'};
test('conditional update scopes both record and version',async()=>{
 const t=createSyncTransport(config,{userId,workspaceId},()=> 'token',async(url,opts)=>{
  assert.ok(url.includes('workspace_id=eq.'+workspaceId));
  assert.ok(url.includes('version=eq.3'));
  assert.equal(opts.method,'PATCH');
  return {ok:true,json:async()=>[{version:4}]};
 });
 assert.equal((await t.update('projects',userId,3,{name:'Teste'})).version,4);
});
test('conflict and logout fail closed',async()=>{
 const t=createSyncTransport(config,{userId,workspaceId},()=> 'token',async()=>({ok:true,json:async()=>[]}));
 await assert.rejects(t.update('products',userId,1,{name:'Teste'}),/Conflito/);
 await assert.rejects(t.update('products',userId,1,{workspace_id:userId}),/Campos/);
 t.close();
 await assert.rejects(t.read('products',userId),/Sessão/);
});

test('list is scoped and bounded',async()=>{
 const t=createSyncTransport(config,{userId,workspaceId},()=> 'token',async(url,opts)=>{
 assert.ok(url.includes('workspace_id=eq.'+workspaceId));assert.ok(url.includes('deleted_at=is.null'));assert.ok(url.includes('limit=50&offset=50'));assert.equal(opts.method,'GET');return {ok:true,json:async()=>[]};});
 await t.list('projects',50);assert.throws(()=>t.list('projects',-1));
});
