-- Permite al rol estándar operar el cierre manual desde Autolavado.
-- Aplicar después de supabase-manager-completion.sql.
BEGIN;

CREATE OR REPLACE FUNCTION private.can_finalize_wash() RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT FROM public.profiles
        WHERE user_id = auth.uid() AND status = 'active'
          AND role IN ('owner', 'admin', 'gestor', 'standard')
    );
$$;
REVOKE ALL ON FUNCTION private.can_finalize_wash() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.can_finalize_wash() TO authenticated;

DROP POLICY IF EXISTS folios_standard_wash_select ON public.referral_folios;
CREATE POLICY folios_standard_wash_select ON public.referral_folios
    FOR SELECT TO authenticated
    USING (
        partner_code = 'AL1' AND qr_request_id IS NOT NULL AND EXISTS (
            SELECT FROM public.profiles AS profile
            WHERE profile.user_id = auth.uid()
              AND profile.status = 'active' AND profile.role = 'standard'
        )
    );

NOTIFY pgrst, 'reload schema';
COMMIT;
