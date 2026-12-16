// Executar apenas em PostgreSQL descartável incorporado. Não usa credenciais externas.
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const db = new PGlite();
const run = sql => db.exec(sql);
const rows = async sql => (await db.query(sql)).rows;
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const login = uid => run(`reset role; set role authenticated; set request.jwt.claim.sub='${uid}';`);

try {
  await run(`
    create role anon; create role authenticated;
    create schema auth; create schema storage;
    grant usage on schema auth,storage to authenticated,anon;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$ select current_setting('request.jwt.claim.sub',true)::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean);
    create table storage.objects(bucket_id text,name text);
    alter table storage.objects enable row level security;
    create policy other_bucket_access on storage.objects for all using(true) with check(true);
    grant select,insert,update,delete on storage.objects to anon,authenticated;
    insert into auth.users values('${a}','owner@example.test',now());
  `);
  await run(await readFile(new URL('../migrations/20261216150222_202612160001_editor.sql',import.meta.url),'utf8'));
  await run(await readFile(new URL('../migrations/20261216171933_editor_media_recovery.sql',import.meta.url),'utf8'));
  await run(`insert into auth.users values('${b}','member@example.test',now())`);
  assert.deepEqual(await rows('select public from storage.buckets'),[{public:false}]);
  await login(a);
  const [space] = await rows('select * from workspaces');
  assert.equal(space.owner_id,a);
  const [product] = await rows(`insert into products(workspace_id,name,primary_gtin) values('${space.id}','Teste','0001') returning *`);
  const path = space.id + '/products/' + product.id + '/original/image_hash.jpg';
  await run(`insert into storage.objects values('product-media','${path}');
    insert into product_codes(workspace_id,product_id,code_type,code_value) values('${space.id}','${product.id}','sig','0001');
    update products set name='Alterado'`);
  assert.equal((await rows('select version from products'))[0].version,2);
  assert.equal((await rows('select * from audit_logs')).length,3);
  assert.equal((await rows('select * from storage.objects')).length,1);
  await assert.rejects(run(`insert into storage.objects values ('product-media','${space.id}/wrong.jpg')`), /row-level security/);
  await login(b);
  const spaces = await rows('select * from workspaces');
  assert.equal(spaces.length,1);
  assert.equal(spaces[0].owner_id,b);
  for (const table of ['products','product_codes','storage.objects','audit_logs']) {
    assert.deepEqual(await rows('select * from ' + table),[]);
  }
  assert.deepEqual(await rows('delete from storage.objects returning *'),[]);
  assert.deepEqual(await rows("update products set name='Outro' returning *"),[]);
  await assert.rejects(run(`insert into products(workspace_id,name) values('${space.id}','Outro')`), /row-level security/);
  await assert.rejects(run(`insert into storage.objects values('product-media','${path}')`), /row-level security/);
  await assert.rejects(run(`insert into product_codes(workspace_id,product_id,code_type,code_value) values('${spaces[0].id}','${product.id}','sig','001')`), /foreign key/);
  await assert.rejects(run(`insert into workspace_members(workspace_id,user_id,role) values('${space.id}','${b}','owner')`), /permission denied/);
  await login(a);
  assert.equal((await rows('select * from storage.objects')).length,1);
  assert.deepEqual(await rows("update storage.objects set name='changed' returning *"),[]);
  const prefix = space.id + '/products/' + product.id + '/original/';
  const paths = ['a','b','c'].map(char => prefix + char.repeat(64) + '.png');
  const orphanQuery = `select * from editor_orphan_photos('${space.id}','${product.id}')`;
  for (const path of paths) await run(`insert into storage.objects values ('product-media','${path}')`);
  assert.deepEqual((await rows(orphanQuery)).map(row => row.storage_path), paths);
  for (const [i,path] of paths.slice(0,2).entries()) {
    const [asset] = await rows(`insert into product_assets(workspace_id,product_id,asset_role,
      storage_path,file_name,mime_type,version_number)
      values ('${space.id}','${product.id}','original','${path}','foto.png','image/png',99)
      returning version_number`);
    assert.equal(asset.version_number, i + 1);
  }
  assert.deepEqual(await rows(orphanQuery), [{storage_path:paths[2]}]);
  await login(b);
  assert.deepEqual(await rows(orphanQuery), []);
  await login(a);
  await assert.rejects(run('update product_assets set version_number=999'), /imutável/);
  await run('delete from storage.objects; delete from products');
  assert.deepEqual(await rows('select * from products'),[]);
  const team = '00000000-0000-4000-8000-000000000003';
  await run(`reset role;
    insert into workspaces(id,kind,name,owner_id) values('${team}','team','Equipe','${a}');
    insert into workspace_members(workspace_id,user_id,role) values ('${team}','${b}','viewer');
    insert into projects(workspace_id,name) values('${team}','Projeto')`);
  await login(b);
  assert.equal((await rows('select * from projects')).length,1);
  assert.deepEqual(await rows("update projects set name='X' returning *"),[]);
  await run("reset role; update workspace_members set role='editor' where role='viewer'");
  await login(b);
  assert.equal((await rows("update projects set name='Y' returning *")).length,1);
  assert.deepEqual(await rows("delete from projects returning *"),[]);
  await run('reset role');
  await run(await readFile(new URL('../migrations/20261216172917_editor_team_management.sql',import.meta.url),'utf8'));
  await login(a);
  const [{team_id: managed}] = await rows("select editor_create_team('Equipe gerenciada') as team_id");
  const [invite] = await rows(`select editor_invite_member('${managed}','member@example.test','viewer') as code`);
  await assert.rejects(run(`select editor_accept_team_invite('${invite.code}')`), /outra conta/);
  await login(b);
  await assert.rejects(run(`select editor_team_members('${managed}')`), /proprietário/);
  assert.deepEqual(await rows(`select editor_accept_team_invite('${invite.code}') as team_id`), [{team_id:managed}]);
  await assert.rejects(run(`select editor_accept_team_invite('${invite.code}')`), /inválido/);
  await assert.rejects(run(`select editor_invite_member('${managed}','other@example.test','editor')`), /proprietário/);
  await login(a);
  assert.equal((await rows(`select * from editor_team_members('${managed}')`)).length, 2);
  await assert.rejects(run(`select editor_change_team_member('${managed}','${a}',null)`), /indisponível/);
  await run(`select editor_change_team_member('${managed}','${b}','editor')`);
  await login(b);
  assert.equal((await rows(`insert into projects(workspace_id,name) values('${managed}','Criado por editor') returning id`)).length,1);
  await login(a);
  await run(`select editor_change_team_member('${managed}','${b}',null)`);
  await login(b);
  assert.deepEqual(await rows(`select * from projects where workspace_id='${managed}'`), []);
  await run('reset role; set role anon');
  await assert.rejects(run('select * from profiles'), /permission denied/);
  assert.deepEqual(await rows('select * from storage.objects'),[]);
  await assert.rejects(run("select editor_create_team('Anônima')"), /permission denied/);
  console.log('OK: personal spaces, teams, invitations, CRUD, RLS, audit, media paths, anonymous access');
} finally { await db.close(); }
