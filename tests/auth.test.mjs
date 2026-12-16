import test from 'node:test';
import assert from 'node:assert/strict';
import { publicConfig, createAuth } from '../src/cloud/auth.js';

const url = 'https://example.supabase.co';
const config = publicConfig(url, 'sb_publishable_example');
const jwt = role => 'header.' + Buffer.from(JSON.stringify({role})).toString('base64url') + '.signature';

test('Cloud activation requires a hosted URL and public key', () => {
  assert.equal(publicConfig('', ''),null);
  assert.equal(publicConfig('http://example.supabase.co',config.key),null);
  assert.equal(publicConfig(url,'sb_secret_example'),null);
  assert.equal(publicConfig(url,jwt('service_role')),null);
  assert.ok(publicConfig(url,jwt('anon')));
});

test('Confirmation, login, personal workspace and session logout use separate requests', async () => {
  const calls = [];
  const responses = [{}, {access_token:'mock',expires_in:3600,user:{id:'a',email:'a@example.org'}},
    [{id:'ws',owner_id:'a'}],null];
  const client = createAuth(config,async (path,options) => {
    calls.push({path,options});
    const next = responses.shift();
    return next ? Response.json(next) : new Response(null,{status:204});
  });
  assert.equal(await client.enter('a@example.org','test',true),null);
  await assert.rejects(client.personalSpace());
  await client.enter('a@example.org','test');
  assert.equal((await client.personalSpace()).id,'ws');
  await client.leave();
  await assert.rejects(client.personalSpace());
  assert.equal(calls[0].path,url+'/auth/v1/signup');
  assert.equal(calls[1].path,url+'/auth/v1/token?grant_type=password');
  assert.equal(calls[2].options.headers.Authorization,'Bearer mock');
  assert.equal(calls[3].path,url+'/auth/v1/logout?scope=local');
  assert.ok(calls.every(c => c.options.cache === 'no-store'));
});

test('Auth rejects mismatched personal space and forgets session on logout failure', async () => {
  const client = createAuth(config,async path => {
    if (path.includes('/logout')) throw Error('offline');
    return Response.json(path.includes('/rest/') ? [{owner_id:'b'}] :
      {access_token:'mock',expires_in:3600,user:{id:'a'}});
  });
  await client.enter('a@example.org','test');
  await assert.rejects(client.personalSpace(), /indisponível/);
  await assert.rejects(client.leave(), /offline/);
  await assert.rejects(client.personalSpace(), /Entre/);
});
