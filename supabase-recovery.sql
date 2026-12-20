begin;
create schema if not exists private;
create table if not exists private.recovery_limits (
    uid uuid primary key references auth.users(id) on delete cascade,
    since timestamptz not null default now(),
    last_send timestamptz,
    sends integer not null default 0,
    checks integer not null default 0
);
alter table private.recovery_limits enable row level security;
revoke all on private.recovery_limits from public, anon, authenticated, service_role;

-- Match only a verified Auth contact belonging to an active managed profile.
create or replace function public.recovery_target(p_contact text, p_channel text, p_action text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare target uuid; usage_row private.recovery_limits;
begin
    if p_channel not in ('email','whatsapp','sms') or p_action not in ('start','finish') then return null; end if;
    select u.id into target from auth.users u join public.profiles p on p.user_id=u.id
    where p.role <> 'owner' and p.status='active' and u.deleted_at is null
      and (u.banned_until is null or u.banned_until < now())
      and case when p_channel='email' then
        u.email_confirmed_at is not null and lower(u.email)=p_contact
      else u.phone_confirmed_at is not null and '+'||ltrim(u.phone,'+')=p_contact end;
    if target is null then return null; end if;
    insert into private.recovery_limits(uid) values(target) on conflict do nothing;
    select * into usage_row from private.recovery_limits where uid=target for update;
    if usage_row.since <= now()-interval '15 minutes' then
        update private.recovery_limits set since=now(),sends=0,checks=0 where uid=target;
    end if;
    if p_action='start' then
        update private.recovery_limits set last_send=now(),sends=sends+1
        where uid=target and sends<3 and (last_send is null or last_send<now()-interval '1 minute');
    else
        update private.recovery_limits set checks=checks+1
        where uid=target and checks<6 and last_send>now()-interval '10 minutes';
    end if;
    if found then return target; end if;
    return null;
end $$;
revoke all on function public.recovery_target(text,text,text) from public,anon,authenticated;
grant execute on function public.recovery_target(text,text,text) to service_role;
commit;
