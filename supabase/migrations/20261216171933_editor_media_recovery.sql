begin;

create function editor_private.assign_asset_version() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if (new.product_id, new.asset_role, new.version_number, new.storage_path, new.parent_asset_id)
       is distinct from
       (old.product_id, old.asset_role, old.version_number, old.storage_path, old.parent_asset_id)
    then
      raise exception 'Identidade da versão da foto é imutável';
    end if;
    return new;
  end if;

  if not editor_private.member(new.workspace_id, array['owner','admin','editor']) then
    raise exception 'Sem permissão para registrar foto';
  end if;

  -- Serialize inserts for the same product, including uploads from different devices.
  perform 1 from public.products p where p.workspace_id = new.workspace_id
    and p.id = new.product_id and p.deleted_at is null for no key update;
  if not found then
    raise exception 'Produto indisponível';
  end if;
  select coalesce(max(a.version_number), 0) + 1 into new.version_number
  from public.product_assets a
  where a.workspace_id = new.workspace_id and a.product_id = new.product_id
    and a.asset_role = new.asset_role;
  return new;
end
$$;
revoke all on function editor_private.assign_asset_version() from public, anon, authenticated;
create index product_assets_version_history
  on public.product_assets(workspace_id, product_id, asset_role, version_number desc);
create trigger assign_asset_version before insert or update on public.product_assets
for each row execute function editor_private.assign_asset_version();

create function public.editor_orphan_photos(space uuid, product uuid, after_path text default '')
returns table(storage_path text)
language sql stable security invoker set search_path = '' as $$
  select o.name
  from storage.objects o
  where editor_private.member(space, array['owner','admin','editor'])
    and o.bucket_id = 'product-media'
    and o.name like space::text || '/products/' || product::text || '/%'
    and o.name ~ '/(original|processed|thumbs)/[a-f0-9]{64}\.(jpg|png|webp|gif|bmp)$'
    and o.name > after_path
    and not exists (select 1 from public.product_assets a
      where a.workspace_id = space and a.product_id = product and a.storage_path = o.name)
  order by o.name
  limit 50
$$;
revoke all on function public.editor_orphan_photos(uuid,uuid,text) from public, anon;
grant execute on function public.editor_orphan_photos(uuid,uuid,text) to authenticated;

commit;
