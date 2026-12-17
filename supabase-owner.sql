-- Ejecutar como postgres DESPUÉS de supabase-partners-setup.sql y supabase-qr-prospectos.sql.
-- La migración no escoge propietario. No volver a ejecutar el setup base sobre estas políticas.
BEGIN;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check
    CHECK (role IN ('owner', 'admin', 'partner'));
CREATE UNIQUE INDEX IF NOT EXISTS profiles_single_owner
    ON public.profiles (role) WHERE role = 'owner';

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE user_id = auth.uid() AND role IN ('owner', 'admin')
    );
$$;

-- Mantener los auxiliares de autorización y el alta inicial fuera de la API pública.
CREATE SCHEMA IF NOT EXISTS private;
CREATE OR REPLACE FUNCTION private.is_owner()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles WHERE user_id = auth.uid() AND role = 'owner'
    );
$$;
REVOKE ALL ON FUNCTION private.is_owner() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_owner() TO authenticated;

-- Se conserva profiles_self_select: lectura del perfil propio y lectura administrativa.
-- El propietario puede gestionar otros perfiles, pero no crear, editar o borrar un owner.
REVOKE ALL ON public.profiles FROM anon, PUBLIC;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.profiles FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
DROP POLICY IF EXISTS profiles_admin_all ON public.profiles;
DROP POLICY IF EXISTS profiles_owner_manage ON public.profiles;
CREATE POLICY profiles_owner_manage ON public.profiles
    FOR ALL TO authenticated
    USING (role <> 'owner' AND (SELECT private.is_owner()))
    WITH CHECK (role <> 'owner' AND (SELECT private.is_owner()));

-- Bloquear escrituras por otras políticas permisivas, incluso si se reinstala profiles_admin_all.
DROP POLICY IF EXISTS profiles_guard_insert ON public.profiles;
CREATE POLICY profiles_guard_insert ON public.profiles AS RESTRICTIVE
    FOR INSERT TO authenticated
    WITH CHECK (role <> 'owner' AND (SELECT private.is_owner()));
DROP POLICY IF EXISTS profiles_guard_update ON public.profiles;
CREATE POLICY profiles_guard_update ON public.profiles AS RESTRICTIVE
    FOR UPDATE TO authenticated
    USING (role <> 'owner' AND (SELECT private.is_owner()))
    WITH CHECK (role <> 'owner' AND (SELECT private.is_owner()));
DROP POLICY IF EXISTS profiles_guard_delete ON public.profiles;
CREATE POLICY profiles_guard_delete ON public.profiles AS RESTRICTIVE
    FOR DELETE TO authenticated
    USING (role <> 'owner' AND (SELECT private.is_owner()));

-- Sin SECURITY DEFINER: además de los permisos, se exige ejecutar como postgres.
CREATE OR REPLACE FUNCTION private.bootstrap_owner(p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_email TEXT;
BEGIN
    IF CURRENT_USER <> 'postgres' THEN
        RAISE EXCEPTION 'Alta reservada a postgres' USING ERRCODE = '42501';
    END IF;

    SELECT email INTO v_email
    FROM auth.users
    WHERE id = p_user_id AND email_confirmed_at IS NOT NULL
      AND NULLIF(BTRIM(email), '') IS NOT NULL
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Se requiere un usuario existente con correo confirmado';
    END IF;

    IF EXISTS (SELECT 1 FROM public.profiles WHERE role = 'owner' AND user_id <> p_user_id) THEN
        RAISE EXCEPTION 'Ya existe otro propietario';
    END IF;
    INSERT INTO public.profiles (user_id, email, role, partner_id)
    VALUES (p_user_id, v_email, 'owner', NULL)
    ON CONFLICT (user_id) DO UPDATE
    SET email = EXCLUDED.email, role = 'owner', partner_id = NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.bootstrap_owner(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.bootstrap_owner(UUID) TO postgres;

-- El canje comprueba el rol directamente. Conservar su lógica y permisos ya instalados.
DO $migration$
DECLARE
    definition TEXT := pg_get_functiondef('public.redeem_wash_pass(text,text,text)'::regprocedure);
    original CONSTANT TEXT := $old$v_profile.role NOT IN ('admin', 'partner')$old$;
    updated CONSTANT TEXT := $new$v_profile.role NOT IN ('owner', 'admin', 'partner')$new$;
BEGIN
    IF strpos(definition, original) > 0 THEN
        EXECUTE replace(definition, original, updated);
    ELSIF strpos(definition, updated) = 0 THEN
        RAISE EXCEPTION 'Versión de redeem_wash_pass no reconocida. Revisar antes de migrar.';
    END IF;
END;
$migration$;

COMMIT;

-- Alta manual separada, una vez verificado el UUID en Authentication > Users:
-- SELECT private.bootstrap_owner('UUID-DEL-USUARIO-CONFIRMADO'::uuid);
