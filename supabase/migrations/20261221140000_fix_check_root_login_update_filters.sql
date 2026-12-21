CREATE OR REPLACE FUNCTION public.check_root_login(p_password text, p_session uuid DEFAULT NULL::uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'extensions'
AS $function$
declare
    r private.root_account;
begin
    select * into r from private.root_account for update;
    if not found then
        return null;
    end if;

    if r.window_start < now() - interval '10 minutes' then
        update private.root_account
        set attempts = 0, window_start = now()
        where singleton = r.singleton;
    elsif r.attempts >= 10 then
        return null;
    end if;

    update private.root_account
    set attempts = attempts + 1
    where singleton = r.singleton;

    if p_password is null or length(btrim(p_password)) < 4 or octet_length(p_password) > 72 then
        return null;
    end if;

    if not r.awaiting_activation then
        if crypt(p_password, r.password_hash) is distinct from r.password_hash then
            return null;
        end if;
    end if;

    if p_session is not null then
        if not exists (
            select from auth.sessions
            where id = p_session
              and user_id = r.uid
              and created_at > now() - interval '2 minutes'
        ) then
            return null;
        end if;
    end if;

    if r.awaiting_activation then
        insert into public.profiles(user_id, email, full_name, role, status)
        values (r.uid, r.email, 'root', 'owner', 'active');

        update private.root_account
        set awaiting_activation = false,
            password_hash = crypt(p_password, gen_salt('bf', 12))
        where singleton = r.singleton;
    end if;

    if p_session is not null then
        update private.root_account
        set approved_session = p_session, attempts = 0
        where singleton = r.singleton;
    end if;

    return r.email;
end
$function$;
