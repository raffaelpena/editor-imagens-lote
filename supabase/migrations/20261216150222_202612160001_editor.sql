begin;

create schema if not exists editor_private;
revoke all on schema editor_private from public, anon;
grant usage on schema editor_private to authenticated;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text, created_at timestamptz not null default now()
);
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('personal','team')),
  name text not null, owner_id uuid not null references public.profiles on delete cascade,
  created_at timestamptz not null default now()
);
create unique index one_personal_space on public.workspaces(owner_id) where kind='personal';
create table public.workspace_members (
  workspace_id uuid references public.workspaces on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  role text not null check (role in ('owner','admin','editor','viewer')),
  joined_at timestamptz not null default now(), primary key(workspace_id,user_id)
);
create index members_by_user on public.workspace_members(user_id, workspace_id);

create function editor_private.provision(uid uuid) returns void
language plpgsql security definer set search_path='' as $$
declare ws uuid;
begin
  insert into public.profiles(id) values(uid) on conflict do nothing;
  insert into public.workspaces(owner_id,name,kind) values(uid,'Pessoal','personal')
    on conflict do nothing;
  select id into strict ws from public.workspaces where owner_id=uid and kind='personal';
  insert into public.workspace_members values(ws,uid,'owner',now()) on conflict do nothing;
end $$;
create function editor_private.on_signup() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform editor_private.provision(new.id);
  return new;
end $$;
revoke all on function editor_private.provision(uuid), editor_private.on_signup() from public, anon, authenticated;
create trigger editor_on_signup after insert on auth.users
  for each row execute function editor_private.on_signup();
select editor_private.provision(id) from auth.users;

create function editor_private.member(ws uuid, roles text[] default array['owner','admin','editor','viewer'])
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.workspace_members m join public.workspaces w on w.id=m.workspace_id
    where m.workspace_id=ws and m.user_id=(select auth.uid()) and m.role=any(roles)
      and (w.kind='team' or w.owner_id=m.user_id)
  )
$$;
revoke all on function editor_private.member(uuid,text[]) from public, anon;
grant execute on function editor_private.member(uuid,text[]) to authenticated;

create table public.projects (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces on delete cascade,
  name text not null, description text, naming_template text, resize_config jsonb, rules_json jsonb, snapshot jsonb,
  version integer not null default 1, created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz,
  unique(workspace_id,id)
);
create table public.products (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces on delete cascade,
  name text not null, supplier text, primary_gtin text, primary_sig_code text, notes text,
  version integer not null default 1, created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz,
  unique(workspace_id,id)
);
create index products_gtin on public.products(workspace_id,primary_gtin);
create index products_sig on public.products(workspace_id,lower(primary_sig_code),lower(supplier));
create table public.product_codes (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, product_id uuid not null,
  code_type text not null check(code_type in ('gtin','sig','internal')), code_value text not null,
  supplier text, is_primary boolean not null default false, created_at timestamptz not null default now(),
  foreign key(workspace_id,product_id) references public.products(workspace_id,id) on delete cascade
);
create unique index product_code_unique on public.product_codes(workspace_id,product_id,code_type,lower(code_value));
create index code_lookup on public.product_codes(workspace_id,code_type,lower(code_value));

create table public.product_assets (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, product_id uuid not null,
  project_id uuid, parent_asset_id uuid, asset_role text not null check(asset_role in ('original','processed','thumbs')),
  version_number integer not null default 1, file_name text not null, mime_type text not null,
  width integer, height integer, size_bytes bigint, sha256_hash text, storage_path text not null unique,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(), deleted_at timestamptz,
  unique(workspace_id,product_id,id),
  foreign key(workspace_id,product_id) references public.products(workspace_id,id) on delete cascade,
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id),
  foreign key(workspace_id,product_id,parent_asset_id) references public.product_assets(workspace_id,product_id,id),
  check(starts_with(storage_path,workspace_id::text||'/products/'||product_id::text||'/'||asset_role||'/'))
);
create table public.processing_reports (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, project_id uuid not null,
  item_count integer not null, summary_json jsonb, csv_storage_path text,
  created_by uuid default auth.uid() references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  foreign key(workspace_id,project_id) references public.projects(workspace_id,id) on delete cascade,
  check(starts_with(csv_storage_path,workspace_id::text||'/reports/'||project_id::text||'/'))
);
create index reports_project on public.processing_reports(workspace_id,project_id);
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces on delete cascade,
  actor_id uuid, entity_type text not null, entity_id uuid, action text not null,
  created_at timestamptz not null default now()
);
create index logs_by_workspace on public.audit_logs(workspace_id,created_at);

create function editor_private.before_write() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.id<>old.id or new.workspace_id<>old.workspace_id then raise exception 'Identidade imutável'; end if;
    new.created_at:=old.created_at;
  end if;
  if tg_table_name <> 'product_codes' then
    if tg_op='INSERT' then new.created_by:=auth.uid(); else new.created_by:=old.created_by; end if;
  end if;
  if tg_table_name in ('products','projects') then
    new.updated_at:=now();
    new.version:=case when tg_op='INSERT' then 1 else old.version+1 end;
  end if;
  if tg_table_name in ('products','projects','product_assets') then
    if new.deleted_at is not null and not editor_private.member(new.workspace_id,array['owner','admin']) then
      raise exception 'Exclusão restrita';
    end if;
  end if;
  return new;
end $$;
create function editor_private.log_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.audit_logs(workspace_id,actor_id,entity_type,entity_id,action)
    select coalesce(new.workspace_id,old.workspace_id), auth.uid(), tg_table_name, coalesce(new.id,old.id), tg_op
    where exists(select 1 from public.workspaces where id=coalesce(new.workspace_id,old.workspace_id));
  return null;
end $$;
revoke all on function editor_private.log_change(), editor_private.before_write() from public,anon,authenticated;

do $$
declare t text;
begin
  foreach t in array array['profiles','workspaces','workspace_members','audit_logs','projects','products','product_codes','product_assets','processing_reports'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    if t in ('profiles','workspaces','workspace_members','audit_logs') then continue; end if;
    execute format('grant insert,update,delete on public.%I to authenticated',t);
    execute format('create policy member_read on public.%I for select to authenticated using (editor_private.member(workspace_id))',t);
    execute format('create policy member_insert on public.%I for insert to authenticated with check (editor_private.member(workspace_id,array[''owner'',''admin'',''editor'']))',t);
    execute format('create policy member_edit on public.%I for update to authenticated using (editor_private.member(workspace_id,array[''owner'',''admin'',''editor''])) with check (editor_private.member(workspace_id,array[''owner'',''admin'',''editor'']))',t);
    execute format('create policy member_delete on public.%I for delete to authenticated using (editor_private.member(workspace_id,array[''owner'',''admin'']))',t);
    execute format('create trigger protect_record before insert or update on public.%I for each row execute function editor_private.before_write()',t);
    execute format('create trigger log_change after insert or update or delete on public.%I for each row execute function editor_private.log_change()',t);
  end loop;
end $$;
create policy own_profile on public.profiles for select to authenticated using (id=(select auth.uid()));
grant update(display_name) on public.profiles to authenticated;
create policy own_name on public.profiles for update to authenticated using (id=(select auth.uid()));
create policy my_spaces on public.workspaces for select to authenticated using (editor_private.member(id));
create policy my_members on public.workspace_members for select to authenticated using (editor_private.member(workspace_id));
create policy space_history on public.audit_logs for select to authenticated using (editor_private.member(workspace_id,array['owner','admin']));

do $$
begin
  if not exists (select 1 from pg_class where oid='storage.objects'::regclass and relrowsecurity) then
    raise exception 'RLS precisa estar ativo em storage.objects';
  end if;
end $$;
insert into storage.buckets(id,name,public) values ('product-media','product-media',false);
create function editor_private.media_allowed(path text, roles text[]) returns boolean
language sql stable set search_path='' as $$
  select exists (
    select 1 from public.workspaces w
    where w.id::text=split_part(path,'/',1) and editor_private.member(w.id,roles)
      and (
        (path ~ '^[0-9a-f-]+/products/[0-9a-f-]+/(original|processed|thumbs)/[a-zA-Z0-9_-]+[.](png|jpg|jpeg|webp|gif|bmp)$'
          and exists(select 1 from public.products p where p.workspace_id=w.id and p.id::text=split_part(path,'/',3)))
        or (path ~ '^[0-9a-f-]+/reports/[0-9a-f-]+/[a-zA-Z0-9_-]+[.]csv$'
          and exists(select 1 from public.projects p where p.workspace_id=w.id and p.id::text=split_part(path,'/',3)))
      )
  )
$$;
revoke all on function editor_private.media_allowed(text,text[]) from public,anon;
grant execute on function editor_private.media_allowed(text,text[]) to authenticated;
create policy editor_media_read on storage.objects for select to authenticated using
  (bucket_id='product-media' and editor_private.media_allowed(name,array['owner','admin','editor','viewer']));
create policy editor_media_insert on storage.objects for insert to authenticated with check
  (bucket_id='product-media' and editor_private.media_allowed(name,array['owner','admin','editor']));
create policy editor_media_delete on storage.objects for delete to authenticated using
  (bucket_id='product-media' and editor_private.media_allowed(name,array['owner','admin']));
-- Outras políticas permissivas do projeto não podem abrir este bucket.
create policy editor_private_anon on storage.objects as restrictive for all to anon
  using (bucket_id <> 'product-media') with check (bucket_id <> 'product-media');
create policy editor_private_read on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'product-media' or editor_private.media_allowed(name,array['owner','admin','editor','viewer']));
create policy editor_private_create on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'product-media' or editor_private.media_allowed(name,array['owner','admin','editor']));
create policy editor_private_remove on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'product-media' or editor_private.media_allowed(name,array['owner','admin']));
create policy editor_immutable_media on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'product-media') with check (bucket_id <> 'product-media');
commit;
