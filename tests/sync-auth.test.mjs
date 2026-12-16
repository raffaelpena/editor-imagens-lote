import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAuth} from '../src/cloud/auth.js';
const user='00000000-0000-4000-8000-000000000001',space='00000000-0000-4000-8000-000000000002';
test('transport is bound to authenticated personal workspace and invalidated on logout',async()=>{
 const auth=createAuth({origin:'https://example.supabase.co',key:'public'},async(url,opts)=>{
  const data=url.includes('/token?')?{access_token:'token',user:{id:user,email:'a@example.com'},expires_in:60}:url.includes('/workspaces?')?[{id:space,owner_id:user}]:[];
  if(url.includes('/products?')) {assert.ok(url.includes('workspace_id=eq.'+space));assert.equal(opts.headers.Authorization,'Bearer token');}
  return {ok:true,json:async()=>data};
 });
 await auth.enter('a@example.com','password');
 const transport=await auth.syncTransport();
 await transport.read('products',user);
 await auth.leave();
 await assert.rejects(transport.read('products',user),/Sessão/);
});
test('expiry invalidates transport',async()=>{
 const auth=createAuth({origin:'https://example.supabase.co',key:'public'},async(url)=>({ok:true,json:async()=>url.includes('/token?')?{access_token:'token',user:{id:user},expires_in:60}:[{id:space,owner_id:user}]}));
 await auth.enter('a@example.com','password');
 const transport=await auth.syncTransport();
 auth.expire();
 await assert.rejects(transport.read('products',user),/Sessão/);
});

test('team transport uses the signed-in member and closes on workspace switch', async () => {
 const team = '00000000-0000-4000-8000-000000000003';
 const owner = '00000000-0000-4000-8000-000000000004';
 const scopes = [];
 const auth = createAuth({origin:'https://example.supabase.co',key:'public'}, async rawUrl => {
   const url = new URL(rawUrl);
   let data = [];
   if (url.pathname.endsWith('/token')) data = {access_token:'token',user:{id:user},expires_in:60};
   if (url.pathname.endsWith('/workspaces')) data = url.searchParams.get('kind') === 'eq.team'
     ? [{id:team,owner_id:owner,name:'Equipe'}] : [{id:space,owner_id:user,name:'Pessoal'}];
   if (url.pathname.endsWith('/products')) scopes.push(url.searchParams.get('workspace_id'));
   return {ok:true,json:async () => data};
 });
 await auth.enter('a@example.com','password');
 const personal = await auth.syncTransport();
 await auth.selectTeam(team);
 await assert.rejects(personal.read('products',user), /Sessão/);
 assert.equal((await auth.activeSpace()).userId,user);
 const shared = await auth.syncTransport();
 await shared.read('products',user);
 await assert.rejects(auth.selectTeam(owner), /Equipe indisponível/);
 await assert.rejects(shared.read('products',user), /Sessão/);
 assert.equal((await auth.activeSpace()).id,team);
 await auth.selectTeam(null);
 const back = await auth.syncTransport();
 await back.read('products',user);
 assert.deepEqual(scopes,['eq.'+team,'eq.'+space]);
});
