-- Ejecutar como postgres tras partners-setup, qr-prospectos, owner y rbac-setup.
-- Sustituye el RPC de canje del repositorio. Revisar personalizaciones antes de instalar.
BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'public' AND tablename = 'profiles'
        AND policyname = 'profiles_guard_update' AND permissive = 'RESTRICTIVE') THEN
        RAISE EXCEPTION 'Primero instala supabase-owner.sql y después supabase-rbac-setup.sql';
    END IF;
END;
$$;

DROP POLICY IF EXISTS profiles_protect_owner_update ON public.profiles;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM public.profiles
        WHERE user_id = auth.uid() AND status = 'active' AND role IN ('owner', 'admin'));
$$;

CREATE OR REPLACE FUNCTION private.is_owner()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT FROM public.profiles
        WHERE user_id = auth.uid() AND status = 'active' AND role = 'owner');
$$;

-- El cajero solo canjea mediante el RPC, sin acceso general a la tabla de folios.
CREATE OR REPLACE FUNCTION public.current_partner_id()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT p.partner_id FROM public.profiles p
        JOIN public.partners s ON s.id = p.partner_id AND s.active
        WHERE p.user_id = auth.uid() AND p.status = 'active' AND p.role IN ('partner', 'socio');
$$;

DROP POLICY IF EXISTS audit_logs_insert_auth ON public.audit_logs;
CREATE POLICY audit_logs_insert_auth ON public.audit_logs FOR INSERT TO authenticated
    WITH CHECK (actor_id = auth.uid() AND EXISTS (
        SELECT FROM public.profiles p WHERE p.user_id = auth.uid() AND p.status = 'active'
    ));

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.roles FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.redeem_wash_pass(
    p_token TEXT DEFAULT NULL,
    p_folio TEXT DEFAULT NULL,
    p_pin TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile public.profiles%ROWTYPE;
    v_sec public.referral_pass_secrets%ROWTYPE;
    v_folio public.referral_folios%ROWTYPE;
    v_partner public.partners%ROWTYPE;
    v_method TEXT;
    v_recent_fails INTEGER;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'UNAUTHORIZED', 'message', 'Debes iniciar sesión como cajero o administrador');
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE user_id = v_uid FOR SHARE;
    IF NOT FOUND OR v_profile.status IS DISTINCT FROM 'active'
        OR v_profile.role NOT IN ('owner', 'admin', 'partner', 'socio', 'cajero')
        OR (v_profile.role IN ('partner', 'socio', 'cajero') AND v_profile.partner_id IS NULL) THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'UNAUTHORIZED', 'message', 'Usuario sin permisos de canje');
    END IF;

    IF NULLIF(TRIM(p_token), '') IS NOT NULL THEN
        v_method := 'qr';
        SELECT * INTO v_sec FROM public.referral_pass_secrets WHERE redeem_token = TRIM(p_token);
        IF NOT FOUND THEN
            RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'message', 'QR no válido o reemplazado por extravío');
        END IF;
        SELECT * INTO v_folio FROM public.referral_folios WHERE id = v_sec.folio_id FOR UPDATE;
    ELSIF NULLIF(TRIM(p_folio), '') IS NOT NULL AND NULLIF(TRIM(p_pin), '') IS NOT NULL THEN
        v_method := 'pin';

        -- Anti fuerza bruta: máx 5 intentos fallidos en 5 minutos
        SELECT COUNT(*) INTO v_recent_fails
        FROM public.redeem_attempts
        WHERE user_id = v_uid
          AND success = FALSE
          AND created_at > NOW() - INTERVAL '5 minutes';

        IF v_recent_fails >= 5 THEN
            RETURN jsonb_build_object('ok', FALSE, 'code', 'RATE_LIMITED', 'message', 'Demasiados intentos fallidos. Espera 5 minutos.');
        END IF;

        SELECT * INTO v_folio
        FROM public.referral_folios
        WHERE UPPER(folio) = UPPER(TRIM(p_folio))
        FOR UPDATE;

        IF NOT FOUND THEN
            INSERT INTO public.redeem_attempts (user_id, folio_input, success) VALUES (v_uid, p_folio, FALSE);
            RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'message', 'Folio no encontrado');
        END IF;

        SELECT * INTO v_sec FROM public.referral_pass_secrets WHERE folio_id = v_folio.id;
    ELSE
        RETURN jsonb_build_object('ok', FALSE, 'code', 'BAD_REQUEST', 'message', 'Proporciona un QR o Folio + PIN');
    END IF;

    -- Validar que el socio solo canjee folios de su sucursal
    IF v_profile.role IN ('partner', 'socio', 'cajero')
        AND v_folio.partner_id IS DISTINCT FROM v_profile.partner_id THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'WRONG_PARTNER', 'message', 'Este folio pertenece a otra sucursal');
    END IF;

    SELECT * INTO v_partner FROM public.partners WHERE id = v_folio.partner_id AND active FOR SHARE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'UNAUTHORIZED', 'message', 'Sucursal no disponible');
    END IF;

    -- Validar PIN antes de exponer los datos del folio
    IF v_method = 'pin' THEN
        IF v_sec.redeem_pin IS NULL OR TRIM(p_pin) <> v_sec.redeem_pin THEN
            INSERT INTO public.redeem_attempts (user_id, folio_input, success) VALUES (v_uid, v_folio.folio, FALSE);
            RETURN jsonb_build_object('ok', FALSE, 'code', 'INVALID_PIN', 'message', 'PIN de seguridad incorrecto');
        END IF;
        INSERT INTO public.redeem_attempts (user_id, folio_input, success) VALUES (v_uid, v_folio.folio, TRUE);
    END IF;

    -- 1. Ya canjeado
    IF v_folio.redeemed_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'code', 'ALREADY_REDEEMED',
            'message', 'QR YA USADO — Este lavado ya fue canjeado anteriormente',
            'folio', v_folio.folio,
            'client_name', v_folio.client_name,
            'redeemed_at', v_folio.redeemed_at,
            'redeem_method', v_folio.redeem_method
        );
    END IF;

    -- 2. Trámite no concluido
    IF v_folio.status <> 'concluido' THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'code', 'NOT_CONCLUDED',
            'message', 'Trámite aún no concluido — No aplica lavado gratis todavía',
            'folio', v_folio.folio,
            'client_name', v_folio.client_name,
            'status', v_folio.status
        );
    END IF;

    -- 3. Vigencia expirada
    IF v_folio.expires_at IS NOT NULL AND v_folio.expires_at < NOW() THEN
        RETURN jsonb_build_object(
            'ok', FALSE,
            'code', 'EXPIRED',
            'message', 'Promoción vencida',
            'folio', v_folio.folio,
            'client_name', v_folio.client_name,
            'expires_at', v_folio.expires_at
        );
    END IF;

    -- 4. Cierre atómico definitivo
    UPDATE public.referral_folios
    SET redeemed_at = NOW(),
        redeemed_by = v_uid,
        redeem_method = v_method
    WHERE id = v_folio.id
    RETURNING * INTO v_folio;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'code', 'VALID_REDEEMED',
        'message', 'FOLIO ORIGINAL VERIFICADO · TRÁMITE CONCLUIDO — LAVADO AUTORIZADO',
        'folio', v_folio.folio,
        'client_name', v_folio.client_name,
        'partner_name', v_partner.name,
        'service_interest', v_folio.service_interest,
        'concluded_at', v_folio.concluded_at,
        'redeemed_at', v_folio.redeemed_at,
        'redeem_method', v_folio.redeem_method
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.redeem_wash_pass(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_wash_pass(TEXT, TEXT, TEXT) TO authenticated;

COMMIT;
