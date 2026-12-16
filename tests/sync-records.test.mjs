import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSyncRecord} from '../src/cloud/sync-records.js';
const id='00000000-0000-4000-8000-000000000001';
test('product staging preserves text codes and excludes credentials',()=>{
 const p=normalizeSyncRecord('products',id,{name:'Produto',primary_sig_code:'004636-1',primary_gtin:'000123',token:'secret'});
 assert.equal(p.primary_sig_code,'004636-1');assert.equal(p.primary_gtin,'000123');assert.equal('token' in p,false);
 assert.throws(()=>normalizeSyncRecord('products',id,{name:'P',primary_gtin:123}));
});
test('project staging normalizes snapshot and excludes images',()=>{
 const p=normalizeSyncRecord('projects',id,{name:' Projeto ',snapshot:{images:['x'],fromText:'a'}});
 assert.equal(p.name,'Projeto');assert.equal('images' in p.snapshot,false);
 assert.throws(()=>normalizeSyncRecord('projects','invalid',{name:'P'}));
});
