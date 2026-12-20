-- After owner + RBAC active. Install the token hook BEFORE provisioning.
begin;
create extension if not exists pgcrypto with schema extensions;
create table if not exists private.root_account (
    singleton boolean primary key default true check (singleton),
    uid uuid unique not null references auth.users(id) on delete restrict,
    email text not null,
    password_hash text not null,
    approved_session uuid,
    attempts int not null default 0,
    window_start timestamptz not null default now()
);
alter table private.root_account enable row level security;
revoke all on private.root_account from public,anon,authenticated,service_role;

-- No PostgREST role is granted for an unverified session.
create or replace function public.root_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c jsonb := event->'claims'; r private.root_account;
begin
    select * into r from private.root_account where uid=(event->>'user_id')::uuid;
    if found then
        if lower(c->>'email') is distinct from r.email then
            raise exception 'Root identity mismatch';
        end if;
        if r.approved_session is null or r.approved_session::text is distinct from c->>'session_id' then
            c := c || '{"role":"root_pending"}'::jsonb;
        end if;
    end if;
    return jsonb_build_object('claims',c);
end $$;
revoke all on function public.root_token_hook(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.root_token_hook(jsonb) to supabase_auth_admin;

create or replace function private.protect_root() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
    if exists(select from private.root_account where uid=old.user_id) then
        raise exception 'Cuenta protegida';
    end if;
    if tg_op='DELETE' then return old; end if;
    return new;
end $$;
drop trigger if exists preserve_root on public.profiles;
create trigger preserve_root before delete or update on public.profiles
for each row execute function private.protect_root();

-- Supabase Auth also supports soft deletion and email changes.
create or replace function private.protect_root_identity() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
    if exists(select from private.root_account where uid=old.id) and
       (new.email is distinct from old.email or new.deleted_at is not null or new.id<>old.id) then
        raise exception 'Identidad protegida';
    end if;
    return new;
end $$;
drop trigger if exists preserve_root_identity on auth.users;
create trigger preserve_root_identity before update of email,deleted_at,id on auth.users
for each row execute function private.protect_root_identity();

create or replace function private.install_root(p_uid uuid,p_email text,p_password text)
returns void language plpgsql security invoker set search_path=pg_catalog,extensions as $$
begin
    if current_user <> 'postgres' or exists(select from pg_roles where rolname='root_pending')
       or not exists(select from auth.users where id=p_uid and email_confirmed_at is not null
           and lower(email)=lower(p_email) and deleted_at is null)
       or exists(select from auth.sessions where user_id=p_uid)
       or not exists(select from pg_policies where schemaname='public' and tablename='profiles'
           and policyname='profiles_guard_delete' and permissive='RESTRICTIVE') then
        raise exception 'Verifica cuenta, sesiones y políticas antes de activar root';
    end if;
    if p_password is null or length(btrim(p_password))<12 or octet_length(p_password)>72 then
        raise exception 'Contraseña no válida';
    end if;
    perform private.bootstrap_owner(p_uid);
    update public.profiles set full_name='root',status='active' where user_id=p_uid;
    insert into private.root_account(uid,email,password_hash)
        values(p_uid,lower(p_email),crypt(p_password,gen_salt('bf',12)));
end $$;
revoke all on function private.install_root(uuid,text,text) from public,anon,authenticated,service_role;

-- The first password is chosen by the mailbox owner. No owner privileges
-- or usable password are created until Auth verifies the email code.
alter table private.root_account add column if not exists awaiting_activation boolean not null default false;
create or replace function private.invite_root(p_email text)
returns void language plpgsql security invoker set search_path=pg_catalog,extensions as $$
declare account uuid;
begin
    select id into strict account from auth.users
    where lower(email)=lower(p_email) and email_confirmed_at is not null and deleted_at is null;
    if current_user <> 'postgres' or exists(select from pg_roles where rolname='root_pending')
       or exists(select from public.profiles where role='owner' or user_id=account)
       or exists(select from auth.sessions where user_id=account)
       or not exists(select from pg_policies where schemaname='public' and tablename='profiles'
           and policyname='profiles_guard_delete' and permissive='RESTRICTIVE') then
        raise exception 'Verifica cuenta, sesiones y políticas antes de activar root';
    end if;
    insert into private.root_account(uid,email,password_hash,awaiting_activation)
        values(account,lower(p_email),'!',true);
end $$;
revoke all on function private.invite_root(text) from public,anon,authenticated,service_role;

-- Both attempts and approvals are serialized. Only the Edge Function can call this RPC.
create or replace function public.check_root_login(p_password text,p_session uuid default null)
returns text language plpgsql security definer set search_path=pg_catalog,extensions as $$
declare r private.root_account;
begin
    select * into r from private.root_account for update;
    if not found then return null; end if;
    if r.window_start < now()-interval '10 minutes' then
        update private.root_account set attempts=0,window_start=now();
    elsif r.attempts >= 10 then return null;
    end if;
    update private.root_account set attempts=attempts+1;
    if p_password is null or length(btrim(p_password))<12 or octet_length(p_password)>72 then return null; end if;
    if not r.awaiting_activation then
        if crypt(p_password,r.password_hash) is distinct from r.password_hash then return null; end if;
    end if;
    if p_session is not null then
        if not exists(select from auth.sessions where id=p_session and user_id=r.uid
            and created_at > now()-interval '2 minutes') then return null; end if;
        if r.awaiting_activation then
            insert into public.profiles(user_id,email,full_name,role,status)
                values(r.uid,r.email,'root','owner','active');
            update private.root_account set awaiting_activation=false,
                password_hash=crypt(p_password,gen_salt('bf',12));
        end if;
        update private.root_account set approved_session=p_session, attempts=0;
    end if;
    return r.email;
end $$;
revoke all on function public.check_root_login(text,uuid) from public,anon,authenticated;
grant execute on function public.check_root_login(text,uuid) to service_role;

create or replace function public.change_root_password(p_password text)
returns boolean language plpgsql security definer set search_path=pg_catalog,extensions as $$
begin
    if p_password is null or length(btrim(p_password))<12 or octet_length(p_password)>72 then return false; end if;
    update private.root_account set password_hash=crypt(p_password,gen_salt('bf',12)), attempts=0
    where uid=auth.uid() and approved_session::text=auth.jwt()->>'session_id'
      and exists(select from auth.sessions s where s.id=approved_session and s.user_id=root_account.uid);
    return found;
end $$;
revoke all on function public.change_root_password(text) from public,anon,service_role;
grant execute on function public.change_root_password(text) to authenticated;
commit;
