// Live smoke test. Requires a service-role key in the process environment.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createMediaTransport } from '../../src/cloud/media.js';
import { createSyncTransport } from '../../src/cloud/sync-transport.js';
import { SUPABASE_URL as origin, SUPABASE_ANON_KEY as key } from '../../src/cloud/config.js';

const adminKey = process.env.EDITOR_TEST_SERVICE_ROLE;
if (!adminKey) throw Error('EDITOR_TEST_SERVICE_ROLE ausente');
const config = {origin, key};
const users = [];
const objects = [];
const transports = [];
let ownerProduct;
let ownerAuth;

async function api(path, {method = 'GET', apiKey = key, token = apiKey, body} = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {apikey:apiKey, Authorization:'Bearer ' + token, 'Content-Type':'application/json',
      Prefer:'return=representation'},
    body:body === undefined ? undefined : JSON.stringify(body),
    signal:AbortSignal.timeout(20000)
  });
  if (!response.ok) throw Error(method + ' ' + path.split('?')[0] + ' HTTP ' + response.status);
  return response.status === 204 ? null : response.json();
}

async function account() {
  const email = 'editor-smoke-' + randomUUID() + '@example.com';
  const password = randomUUID() + randomUUID();
  const user = await api('/auth/v1/admin/users', {
    method:'POST', apiKey:adminKey, body:{email,password,email_confirm:true}
  });
  users.push(user.id);
  const session = await api('/auth/v1/token?grant_type=password', {method:'POST', body:{email,password}});
  const [space] = await api('/rest/v1/workspaces?select=id,owner_id', {token:session.access_token});
  assert.equal(space.owner_id, user.id);
  const identity = {userId:user.id, workspaceId:space.id};
  const sync = createSyncTransport(config, identity, () => session.access_token);
  const media = createMediaTransport(config, identity, () => session.access_token);
  transports.push(sync, media);
  return {sync, media, identity, email, token:session.access_token};
}

try {
  const owner = await account();
  ownerAuth = owner;
  const guest = await account();
  const rpc = (account, operation, body) => api('/rest/v1/rpc/editor_' + operation,
    {method:'POST', token:account.token, body});
  const team = await rpc(owner,'create_team',{team_name:'Equipe temporária do editor'});
  const invite = await rpc(owner,'invite_member',{team_id:team,recipient:guest.email,member_role:'viewer'});
  await assert.rejects(rpc(owner,'accept_team_invite',{invite_code:invite}), /HTTP 403/);
  assert.equal(await rpc(guest,'accept_team_invite',{invite_code:invite}),team);
  await assert.rejects(rpc(guest,'accept_team_invite',{invite_code:invite}), /HTTP 403/);
  await assert.rejects(rpc(guest,'team_members',{team_id:team}), /HTTP 403/);
  const members = await rpc(owner,'team_members',{team_id:team});
  assert.equal(members.find(member=>member.user_id===guest.identity.userId).role,'viewer');
  const guestTeam = createSyncTransport(config,{...guest.identity,workspaceId:team},()=>guest.token);
  transports.push(guestTeam);
  const project = randomUUID();
  await assert.rejects(guestTeam.create('projects',project,{name:'Tentativa como leitor'}), /Falha/);
  await rpc(owner,'change_team_member',{team_id:team,member_id:guest.identity.userId,member_role:'editor'});
  assert.equal((await guestTeam.create('projects',project,{name:'Criado como editor'})).version,1);
  await rpc(owner,'change_team_member',{team_id:team,member_id:guest.identity.userId,member_role:null});
  assert.deepEqual(await guestTeam.read('projects',project),[]);
  console.log('OK equipe, convite vinculado ao e-mail, papéis e revogação de acesso');

  const product = randomUUID();
  ownerProduct = product;
  const created = await owner.sync.create('products', product, {name:'Editor smoke'});
  assert.equal(created.version, 1);
  const remote = await owner.sync.update('products', product, 1, {name:'Primeira mudança'});
  assert.equal(remote.version, 2);
  await assert.rejects(owner.sync.update('products', product, 1, {name:'Envio desatualizado'}));
  assert.deepEqual(await guest.sync.read('products', product), []);
  const [shown] = await owner.sync.read('products', product);
  assert.equal(shown.name, 'Primeira mudança');
  const resolved = await owner.sync.update('products', product, shown.version, {name:'Conflito resolvido'});
  assert.equal(resolved.version, 3);
  console.log('OK conflito de versão, leitura e atualização condicionada');

  const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJ1sAAAAASUVORK5CYII=', 'base64')], {type:'image/png'});
  const gif = new Blob([Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')], {type:'image/gif'});
  const first = await owner.media.uploadObject(product, 'original', png);
  objects.push(first.storage_path);
  const saved = await owner.media.registerAsset(first, {fileName:'teste.png'});
  assert.equal(saved.version_number, 1);
  const second = await owner.media.uploadObject(product, 'original', gif);
  objects.push(second.storage_path);

  assert.deepEqual(await owner.media.listOrphans(product), [{storage_path:second.storage_path}]);
  assert.deepEqual(await guest.media.listOrphans(product), []);
  await assert.rejects(api('/rest/v1/rpc/editor_orphan_photos', {
    method:'POST', body:{space:owner.identity.workspaceId, product}
  }));
  assert.deepEqual(await api('/rest/v1/rpc/editor_orphan_photos', {
    method:'POST', token:guest.token, body:{space:owner.identity.workspaceId, product}
  }), []);
  const forbidden = await fetch(origin + '/storage/v1/object/authenticated/product-media/' + second.storage_path,
    {headers:{apikey:key, Authorization:'Bearer ' + guest.token}, signal:AbortSignal.timeout(20000)});
  assert.equal(forbidden.ok, false);
  const recovered = await owner.media.recoverOrphan(product, second.storage_path);
  assert.equal(recovered.version_number, 2);
  assert.deepEqual(await owner.media.listOrphans(product), []);
  assert.equal((await owner.media.download(recovered)).size, gif.size);
  const again = await owner.media.recoverOrphan(product, second.storage_path);
  assert.equal(again.id, recovered.id);
  assert.equal(again.version_number, 2);
  console.log('OK Storage privado, recuperação sem fila, versão automática e idempotência');
} finally {
  for (const transport of transports) transport.close();
  const cleanup = [];
  if (objects.length) cleanup.push(api('/storage/v1/object/product-media', {
    method:'DELETE', apiKey:adminKey, body:{prefixes:objects}
  }));
  if (ownerProduct && ownerAuth) cleanup.push(api('/rest/v1/products?id=eq.' + ownerProduct,
    {method:'DELETE', apiKey:adminKey}));
  const removed = await Promise.allSettled(cleanup);
  const accounts = await Promise.allSettled(users.map(id =>
    api('/auth/v1/admin/users/' + id, {method:'DELETE',apiKey:adminKey})));
  const failures = [...removed,...accounts].filter(result => result.status === 'rejected');
  if (failures.length) {
    for (const failure of failures) console.error(failure.reason.message);
    throw Error('Limpeza do teste incompleta');
  }
  console.log('OK limpeza de objetos, produto e contas temporárias');
}
