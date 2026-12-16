begin;

create table editor_private.team_invites (
  token_hash bytea primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  email text not null,
  role text not null check (role in ('admin','editor','viewer')),
  expires_at timestamptz not null
);
create index team_invites_recipient on editor_private.team_invites(workspace_id,email);
revoke all on editor_private.team_invites from public, anon, authenticated;

create function editor_private.require_team_owner(team_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.workspaces w
    where w.id = team_id and w.kind = 'team' and w.owner_id = auth.uid())
  then raise exception using errcode = '42501', message = 'Somente o proprietário pode gerenciar a equipe';
  end if;
end
$$;
revoke all on function editor_private.require_team_owner(uuid) from public, anon, authenticated;

create function public.editor_create_team(team_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare member_id uuid := auth.uid(); team_id uuid;
begin
  if member_id is null then raise exception using errcode = '42501', message = 'Entre na conta'; end if;
  if team_name is null or char_length(btrim(team_name)) not between 1 and 80 then
    raise exception using errcode = '22023', message = 'Nome de equipe inválido';
  end if;
  insert into public.workspaces(kind,name,owner_id) values ('team',btrim(team_name),member_id)
    returning id into team_id;
  insert into public.workspace_members(workspace_id,user_id,role) values (team_id,member_id,'owner');
  return team_id;
end
$$;

create function public.editor_invite_member(team_id uuid, recipient text, member_role text)
returns text
language plpgsql security definer set search_path = '' as $$
declare token text := gen_random_uuid()::text;
begin
  perform editor_private.require_team_owner(team_id);
  recipient := lower(btrim(recipient));
  if recipient is null or char_length(recipient) > 254 or recipient !~ '^[^[:space:]@]+@[^[:space:]@]+$'
    or member_role is null or member_role not in ('admin','editor','viewer') then
    raise exception using errcode = '22023', message = 'E-mail ou papel inválido';
  end if;
  perform 1 from public.workspaces w where w.id = team_id for no key update;
  delete from editor_private.team_invites i where i.workspace_id = team_id
    and (i.email = recipient or i.expires_at <= now());
  insert into editor_private.team_invites values
    (sha256(convert_to(token,'UTF8')),team_id,recipient,member_role,now() + interval '7 days');
  return token;
end
$$;

create function public.editor_accept_team_invite(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare member_id uuid := auth.uid(); team_id uuid; invitation editor_private.team_invites%rowtype;
begin
  if member_id is null or invite_code is null or char_length(btrim(invite_code)) <> 36 then
    raise exception using errcode = '22023', message = 'Convite inválido';
  end if;
  select i.workspace_id into team_id from editor_private.team_invites i
    where i.token_hash = sha256(convert_to(lower(btrim(invite_code)),'UTF8'));
  perform 1 from public.workspaces w where w.id = team_id for no key update;
  select i.* into invitation from editor_private.team_invites i join auth.users u on u.id = member_id
    where i.token_hash = sha256(convert_to(lower(btrim(invite_code)),'UTF8'))
      and i.email = lower(u.email) and u.email_confirmed_at is not null and i.expires_at > now()
    for update of i;
  if not found then
    raise exception using errcode = '42501', message = 'Convite inválido, expirado ou destinado a outra conta';
  end if;
  insert into public.workspace_members(workspace_id,user_id,role)
    values (invitation.workspace_id,member_id,invitation.role)
    on conflict (workspace_id,user_id) do nothing;
  delete from editor_private.team_invites where token_hash = invitation.token_hash;
  return invitation.workspace_id;
end
$$;

create function public.editor_team_members(team_id uuid)
returns table(user_id uuid, email text, role text)
language plpgsql security definer set search_path = '' as $$
begin
  perform editor_private.require_team_owner(team_id);
  return query select m.user_id,u.email::text,m.role from public.workspace_members m
    join auth.users u on u.id = m.user_id
    where m.workspace_id = team_id order by u.email,m.user_id;
end
$$;

create function public.editor_change_team_member(team_id uuid, member_id uuid, member_role text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform editor_private.require_team_owner(team_id);
  if member_role is not null and member_role not in ('admin','editor','viewer') then
    raise exception using errcode = '22023', message = 'Papel inválido';
  end if;
  perform 1 from public.workspaces w where w.id = team_id for no key update;
  if not exists (select 1 from public.workspace_members m
    where m.workspace_id = team_id and m.user_id = member_id and m.role <> 'owner') then
    raise exception using errcode = '22023', message = 'Membro indisponível';
  end if;
  if member_role is null then
    delete from public.workspace_members m
      where m.workspace_id = team_id and m.user_id = member_id and m.role <> 'owner';
    delete from editor_private.team_invites i using auth.users u
      where u.id = member_id and i.workspace_id = team_id and i.email = lower(u.email);
    return;
  end if;
  update public.workspace_members m set role = member_role
    where m.workspace_id = team_id and m.user_id = member_id and m.role <> 'owner';
  if not found then raise exception using errcode = '22023', message = 'Membro indisponível'; end if;
end
$$;

revoke all on function public.editor_create_team(text), public.editor_invite_member(uuid,text,text),
  public.editor_accept_team_invite(text), public.editor_team_members(uuid),
  public.editor_change_team_member(uuid,uuid,text) from public, anon;
grant execute on function public.editor_create_team(text), public.editor_invite_member(uuid,text,text),
  public.editor_accept_team_invite(text), public.editor_team_members(uuid),
  public.editor_change_team_member(uuid,uuid,text) to authenticated;

commit;
