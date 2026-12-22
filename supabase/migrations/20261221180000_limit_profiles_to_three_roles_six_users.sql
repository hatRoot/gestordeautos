ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS profiles_role_check;

ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_role_check CHECK (
        role = ANY (ARRAY['owner', 'admin', 'standard']::text[])
    );

CREATE OR REPLACE FUNCTION private.enforce_profiles_user_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
    PERFORM pg_advisory_xact_lock(78124531);

    IF (SELECT count(*) FROM public.profiles) >= 6 THEN
        RAISE EXCEPTION 'límite de 6 usuarios alcanzado'
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS profiles_user_limit_before_insert ON public.profiles;
CREATE TRIGGER profiles_user_limit_before_insert
    BEFORE INSERT ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION private.enforce_profiles_user_limit();
