-- ============================================================================
-- GESTOR DE AUTOS — ESQUEMA SUPABASE PARA SOCIOS QR, CUPONES APPLE Y CANJE
-- Ejecutar una sola vez en: Supabase Dashboard > SQL Editor > New Query
-- Después, ejecutar supabase-qr-prospectos.sql para habilitar el formulario QR.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. SOCIOS / AUTOLAVADOS ALIADOS
CREATE TABLE IF NOT EXISTS public.partners (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    commission_mxn INTEGER NOT NULL DEFAULT 500,
    validity_days INTEGER NOT NULL DEFAULT 30,
    promo_headline TEXT NOT NULL DEFAULT 'Escanea y activa un lavado básico gratis en tu próxima visita',
    promo_terms TEXT NOT NULL DEFAULT 'Válido por 1 lavado básico (auto sedán/compacto) al concluir y liquidar un trámite vehicular con Gestor de Autos. Vigencia de 30 días naturales posteriores a la conclusión del trámite. Personal, intransferible y de un solo uso.',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. PERFILES DE ACCESO (ADMIN vs PARTNER)
CREATE TABLE IF NOT EXISTS public.profiles (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    full_name TEXT,
    role TEXT NOT NULL DEFAULT 'partner' CHECK (role IN ('admin', 'partner')),
    partner_id UUID REFERENCES public.partners(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. FOLIOS GENERADOS POR QR
CREATE TABLE IF NOT EXISTS public.referral_folios (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    partner_id UUID NOT NULL REFERENCES public.partners(id) ON DELETE RESTRICT,
    partner_code TEXT NOT NULL,
    folio TEXT UNIQUE NOT NULL,
    seq_date DATE NOT NULL DEFAULT CURRENT_DATE,
    seq_number INTEGER NOT NULL,
    client_name TEXT NOT NULL DEFAULT 'Prospecto',
    client_phone TEXT DEFAULT '',
    service_interest TEXT NOT NULL DEFAULT 'Trámite Vehicular',
    status TEXT NOT NULL DEFAULT 'generado'
        CHECK (status IN ('generado', 'contactado', 'en_proceso', 'concluido', 'no_concretado')),
    status_note TEXT DEFAULT '',
    commission_mxn INTEGER NOT NULL DEFAULT 500,
    commission_paid BOOLEAN NOT NULL DEFAULT FALSE,
    commission_paid_at TIMESTAMPTZ,
    concluded_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    review_clicked_at TIMESTAMPTZ,
    reviewer_name TEXT DEFAULT '',
    review_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
    redeemed_at TIMESTAMPTZ,
    redeemed_by UUID REFERENCES auth.users(id),
    redeem_method TEXT CHECK (redeem_method IN ('qr', 'pin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_referral_folios_partner_date
    ON public.referral_folios (partner_id, seq_date, seq_number);

-- 4. SECRETOS DE TICKET (SOLO ACCESIBLE POR ADMIN / FUNCIONES SEGURAS)
-- Mantiene los tokens y PINes ocultos a los socios/cajeros para evitar auto-canjes.
CREATE TABLE IF NOT EXISTS public.referral_pass_secrets (
    folio_id UUID PRIMARY KEY REFERENCES public.referral_folios(id) ON DELETE CASCADE,
    redeem_token TEXT UNIQUE NOT NULL,
    redeem_pin TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rotated_at TIMESTAMPTZ
);

-- 5. AUDITORÍA DE INTENTOS DE CANJE MANUAL (ANTI FUERZA BRUTA EN PIN)
CREATE TABLE IF NOT EXISTS public.redeem_attempts (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL,
    folio_input TEXT,
    success BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Trigger para updated_at
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_referral_folios_updated_at ON public.referral_folios;
CREATE TRIGGER trg_referral_folios_updated_at
    BEFORE UPDATE ON public.referral_folios
    FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ============================================================================
-- FUNCIONES DE ROL Y ROW LEVEL SECURITY (RLS)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.profiles
        WHERE user_id = auth.uid() AND role = 'admin'
    );
$$;

CREATE OR REPLACE FUNCTION public.current_partner_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT partner_id FROM public.profiles
    WHERE user_id = auth.uid()
    LIMIT 1;
$$;

ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_folios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_pass_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.redeem_attempts ENABLE ROW LEVEL SECURITY;

-- Políticas partners
DROP POLICY IF EXISTS partners_admin_all ON public.partners;
CREATE POLICY partners_admin_all ON public.partners
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS partners_member_select ON public.partners;
CREATE POLICY partners_member_select ON public.partners
    FOR SELECT USING (id = public.current_partner_id());

-- Políticas profiles
DROP POLICY IF EXISTS profiles_self_select ON public.profiles;
CREATE POLICY profiles_self_select ON public.profiles
    FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS profiles_admin_all ON public.profiles;
CREATE POLICY profiles_admin_all ON public.profiles
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Políticas referral_folios
DROP POLICY IF EXISTS folios_admin_all ON public.referral_folios;
CREATE POLICY folios_admin_all ON public.referral_folios
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS folios_partner_select ON public.referral_folios;
CREATE POLICY folios_partner_select ON public.referral_folios
    FOR SELECT USING (partner_id = public.current_partner_id());

-- Políticas referral_pass_secrets (ESTRICTAMENTE SOLO ADMIN)
DROP POLICY IF EXISTS pass_secrets_admin_all ON public.referral_pass_secrets;
CREATE POLICY pass_secrets_admin_all ON public.referral_pass_secrets
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Políticas redeem_attempts (SOLO ADMIN)
DROP POLICY IF EXISTS redeem_attempts_admin_select ON public.redeem_attempts;
CREATE POLICY redeem_attempts_admin_select ON public.redeem_attempts
    FOR SELECT USING (public.is_admin());

-- ============================================================================
-- FUNCIONES RPC ATÓMICAS
-- ============================================================================

-- A. Obtener info pública del autolavado para qr.html
CREATE OR REPLACE FUNCTION public.get_partner_public_info(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_partner public.partners%ROWTYPE;
BEGIN
    SELECT * INTO v_partner
    FROM public.partners
    WHERE UPPER(code) = UPPER(TRIM(p_code)) AND active = TRUE
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'message', 'Socio no encontrado o inactivo');
    END IF;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'code', v_partner.code,
        'name', v_partner.name,
        'validity_days', v_partner.validity_days,
        'promo_headline', v_partner.promo_headline,
        'promo_terms', v_partner.promo_terms
    );
END;
$$;

-- B. Generar folio consecutivo atómico al activar QR (ej. AL1-071226-01)
CREATE OR REPLACE FUNCTION public.create_partner_folio(
    p_partner_code TEXT,
    p_service TEXT DEFAULT 'Trámite Vehicular',
    p_client_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_partner public.partners%ROWTYPE;
    v_today DATE := (NOW() AT TIME ZONE 'America/Mexico_City')::DATE;
    v_next_seq INTEGER;
    v_folio TEXT;
    v_clean_name TEXT;
    v_clean_service TEXT;
    v_row public.referral_folios%ROWTYPE;
BEGIN
    SELECT * INTO v_partner
    FROM public.partners
    WHERE UPPER(code) = UPPER(TRIM(p_partner_code)) AND active = TRUE
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Código de socio inválido o inactivo';
    END IF;

    -- Candado transaccional para evitar folios repetidos bajo escaneos simultáneos
    PERFORM pg_advisory_xact_lock(hashtext(UPPER(v_partner.code) || ':' || TO_CHAR(v_today, 'YYYYMMDD')));

    SELECT COALESCE(MAX(seq_number), 0) + 1 INTO v_next_seq
    FROM public.referral_folios
    WHERE partner_id = v_partner.id AND seq_date = v_today;

    v_folio := UPPER(v_partner.code) || '-' || TO_CHAR(v_today, 'DDMMYY') || '-' || LPAD(v_next_seq::TEXT, GREATEST(2, LENGTH(v_next_seq::TEXT)), '0');
    v_clean_name := COALESCE(NULLIF(TRIM(p_client_name), ''), 'Prospecto QR');
    v_clean_service := COALESCE(NULLIF(TRIM(p_service), ''), 'Trámite Vehicular');

    INSERT INTO public.referral_folios (
        partner_id, partner_code, folio, seq_date, seq_number,
        client_name, service_interest, status, commission_mxn
    )
    VALUES (
        v_partner.id, UPPER(v_partner.code), v_folio, v_today, v_next_seq,
        v_clean_name, v_clean_service, 'generado', v_partner.commission_mxn
    )
    RETURNING * INTO v_row;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'id', v_row.id,
        'folio', v_row.folio,
        'partner_code', v_row.partner_code,
        'partner_name', v_partner.name,
        'service_interest', v_row.service_interest,
        'created_at', v_row.created_at
    );
END;
$$;

-- C. Admin actualiza estado del folio y emite Token + PIN al concluir
CREATE OR REPLACE FUNCTION public.admin_set_folio_status(
    p_folio_id UUID,
    p_status TEXT,
    p_status_note TEXT DEFAULT NULL,
    p_client_name TEXT DEFAULT NULL,
    p_client_phone TEXT DEFAULT NULL,
    p_service TEXT DEFAULT NULL,
    p_review_confirmed BOOLEAN DEFAULT NULL,
    p_commission_paid BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_folio public.referral_folios%ROWTYPE;
    v_partner public.partners%ROWTYPE;
    v_secret public.referral_pass_secrets%ROWTYPE;
    v_token TEXT;
    v_pin TEXT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Solo el administrador puede actualizar estados';
    END IF;

    SELECT * INTO v_folio FROM public.referral_folios WHERE id = p_folio_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Folio no encontrado';
    END IF;

    SELECT * INTO v_partner FROM public.partners WHERE id = v_folio.partner_id;

    UPDATE public.referral_folios
    SET
        status = COALESCE(p_status, status),
        status_note = COALESCE(p_status_note, status_note),
        client_name = COALESCE(NULLIF(TRIM(p_client_name), ''), client_name),
        client_phone = COALESCE(p_client_phone, client_phone),
        service_interest = COALESCE(NULLIF(TRIM(p_service), ''), service_interest),
        review_confirmed = COALESCE(p_review_confirmed, review_confirmed),
        commission_paid = COALESCE(p_commission_paid, commission_paid),
        commission_paid_at = CASE
            WHEN p_commission_paid IS TRUE AND commission_paid_at IS NULL THEN NOW()
            WHEN p_commission_paid IS FALSE THEN NULL
            ELSE commission_paid_at
        END,
        concluded_at = CASE
            WHEN COALESCE(p_status, status) = 'concluido' AND concluded_at IS NULL THEN NOW()
            ELSE concluded_at
        END,
        expires_at = CASE
            WHEN COALESCE(p_status, status) = 'concluido' AND expires_at IS NULL
                THEN NOW() + MAKE_INTERVAL(days => COALESCE(v_partner.validity_days, 30))
            ELSE expires_at
        END
    WHERE id = p_folio_id
    RETURNING * INTO v_folio;

    IF v_folio.status = 'concluido' THEN
        SELECT * INTO v_secret FROM public.referral_pass_secrets WHERE folio_id = v_folio.id;
        IF NOT FOUND THEN
            v_token := ENCODE(gen_random_bytes(12), 'hex');
            v_pin := LPAD((FLOOR(RANDOM() * 10000))::INT::TEXT, 4, '0');
            INSERT INTO public.referral_pass_secrets (folio_id, redeem_token, redeem_pin)
            VALUES (v_folio.id, v_token, v_pin)
            RETURNING * INTO v_secret;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'folio', to_jsonb(v_folio),
        'redeem_token', v_secret.redeem_token,
        'redeem_pin', v_secret.redeem_pin
    );
END;
$$;

-- D. Admin regenera QR + PIN en caso de extravío total (invalida el anterior)
CREATE OR REPLACE FUNCTION public.admin_regenerate_pass(p_folio_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_folio public.referral_folios%ROWTYPE;
    v_new_token TEXT;
    v_new_pin TEXT;
BEGIN
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Solo el administrador puede regenerar pases';
    END IF;

    SELECT * INTO v_folio FROM public.referral_folios WHERE id = p_folio_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Folio no encontrado';
    END IF;
    IF v_folio.status <> 'concluido' THEN
        RAISE EXCEPTION 'El trámite debe estar concluido para emitir un pase';
    END IF;
    IF v_folio.redeemed_at IS NOT NULL THEN
        RAISE EXCEPTION 'Este lavado ya fue canjeado y no puede regenerarse';
    END IF;

    v_new_token := ENCODE(gen_random_bytes(12), 'hex');
    v_new_pin := LPAD((FLOOR(RANDOM() * 10000))::INT::TEXT, 4, '0');

    INSERT INTO public.referral_pass_secrets (folio_id, redeem_token, redeem_pin, rotated_at)
    VALUES (v_folio.id, v_new_token, v_new_pin, NOW())
    ON CONFLICT (folio_id) DO UPDATE
    SET redeem_token = EXCLUDED.redeem_token,
        redeem_pin = EXCLUDED.redeem_pin,
        rotated_at = NOW();

    RETURN jsonb_build_object(
        'ok', TRUE,
        'folio', v_folio.folio,
        'redeem_token', v_new_token,
        'redeem_pin', v_new_pin
    );
END;
$$;

-- E. Consulta pública segura del Pase Verde Apple (ticket.html?t=TOKEN)
CREATE OR REPLACE FUNCTION public.get_public_wash_pass(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sec public.referral_pass_secrets%ROWTYPE;
    v_folio public.referral_folios%ROWTYPE;
    v_partner public.partners%ROWTYPE;
    v_unlocked BOOLEAN;
BEGIN
    SELECT * INTO v_sec FROM public.referral_pass_secrets WHERE redeem_token = TRIM(p_token);
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'message', 'Pase no encontrado o reemplazado por extravío');
    END IF;

    SELECT * INTO v_folio FROM public.referral_folios WHERE id = v_sec.folio_id;
    SELECT * INTO v_partner FROM public.partners WHERE id = v_folio.partner_id;

    v_unlocked := (v_folio.review_clicked_at IS NOT NULL) OR (v_folio.review_confirmed IS TRUE);

    RETURN jsonb_build_object(
        'ok', TRUE,
        'folio', v_folio.folio,
        'client_name', v_folio.client_name,
        'partner_name', v_partner.name,
        'partner_code', v_partner.code,
        'promo_terms', v_partner.promo_terms,
        'service_interest', v_folio.service_interest,
        'status', v_folio.status,
        'concluded_at', v_folio.concluded_at,
        'expires_at', v_folio.expires_at,
        'redeemed_at', v_folio.redeemed_at,
        'review_unlocked', v_unlocked,
        'reviewer_name', v_folio.reviewer_name,
        'redeem_pin', CASE WHEN v_unlocked AND v_folio.status = 'concluido' THEN v_sec.redeem_pin ELSE NULL END
    );
END;
$$;

-- F. Registrar paso de reseña en Google Maps y desbloquear Pase Verde + PIN
CREATE OR REPLACE FUNCTION public.mark_pass_review_step(
    p_token TEXT,
    p_reviewer_name TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sec public.referral_pass_secrets%ROWTYPE;
BEGIN
    SELECT * INTO v_sec FROM public.referral_pass_secrets WHERE redeem_token = TRIM(p_token);
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'message', 'Pase no encontrado');
    END IF;

    UPDATE public.referral_folios
    SET review_clicked_at = COALESCE(review_clicked_at, NOW()),
        reviewer_name = COALESCE(NULLIF(TRIM(p_reviewer_name), ''), reviewer_name)
    WHERE id = v_sec.folio_id;

    RETURN public.get_public_wash_pass(p_token);
END;
$$;

-- G. Canje atómico único en caja (por QR o por Folio + PIN en caso de extravío)
CREATE OR REPLACE FUNCTION public.redeem_wash_pass(
    p_token TEXT DEFAULT NULL,
    p_folio TEXT DEFAULT NULL,
    p_pin TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

    SELECT * INTO v_profile FROM public.profiles WHERE user_id = v_uid;
    IF NOT FOUND OR v_profile.role NOT IN ('admin', 'partner') THEN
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
    IF v_profile.role = 'partner' AND v_folio.partner_id <> v_profile.partner_id THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'WRONG_PARTNER', 'message', 'Este folio pertenece a otra sucursal');
    END IF;

    SELECT * INTO v_partner FROM public.partners WHERE id = v_folio.partner_id;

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

    -- 4. Validar PIN en canje manual
    IF v_method = 'pin' THEN
        IF v_sec.redeem_pin IS NULL OR TRIM(p_pin) <> v_sec.redeem_pin THEN
            INSERT INTO public.redeem_attempts (user_id, folio_input, success) VALUES (v_uid, v_folio.folio, FALSE);
            RETURN jsonb_build_object('ok', FALSE, 'code', 'INVALID_PIN', 'message', 'PIN de seguridad incorrecto');
        END IF;
        INSERT INTO public.redeem_attempts (user_id, folio_input, success) VALUES (v_uid, v_folio.folio, TRUE);
    END IF;

    -- 5. Cierre atómico definitivo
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

-- Permisos de ejecución para RPCs
GRANT EXECUTE ON FUNCTION public.get_partner_public_info(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_partner_folio(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_wash_pass(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_pass_review_step(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_wash_pass(TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_folio_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_regenerate_pass(UUID) TO authenticated;

-- Seed inicial de ejemplo para el primer autolavado (puedes renombrarlo luego desde Admin)
INSERT INTO public.partners (code, name, commission_mxn, validity_days)
VALUES ('AL1', 'Autolavado Aliado #1', 500, 30)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- NOTA PARA CREAR TU USUARIO ADMIN Y EL USUARIO DEL AUTOLAVADO:
-- 1. Crea ambos usuarios en Supabase > Authentication > Users (Add user).
-- 2. Copia sus UUID y ejecuta (reemplazando los UUID reales):
--
-- INSERT INTO public.profiles (user_id, email, full_name, role, partner_id)
-- VALUES ('TU-UUID-DE-ADMIN', 'tu-correo@gestordeautos.com.mx', 'Administrador', 'admin', NULL);
--
-- INSERT INTO public.profiles (user_id, email, full_name, role, partner_id)
-- SELECT 'UUID-DEL-DUENO-AUTOLAVADO', 'dueno@autolavado.com', 'Autolavado Aliado #1', 'partner', id
-- FROM public.partners WHERE code = 'AL1';
-- ============================================================================
