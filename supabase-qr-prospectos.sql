-- Ejecutar después de supabase-partners-setup.sql. Se puede repetir.
BEGIN;

ALTER TABLE public.referral_folios ADD COLUMN IF NOT EXISTS qr_request_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS referral_folios_qr_request_id_uidx
    ON public.referral_folios (qr_request_id) WHERE qr_request_id IS NOT NULL;

-- Actualizar también el generador instalado. LPAD con longitud fija recortaba el folio 100.
CREATE OR REPLACE FUNCTION public.create_partner_folio(
    p_partner_code TEXT,
    p_service TEXT DEFAULT 'Trámite Vehicular',
    p_client_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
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

CREATE OR REPLACE FUNCTION public.create_qr_prospect(
    p_partner_code TEXT,
    p_service TEXT,
    p_client_name TEXT,
    p_client_phone TEXT,
    p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_name TEXT := BTRIM(p_client_name);
    v_service TEXT := BTRIM(p_service);
    v_partner_code TEXT := UPPER(BTRIM(p_partner_code));
    v_folio TEXT;
    v_partner_name TEXT;
    v_created JSONB;
BEGIN
    IF p_request_id IS NULL OR NULLIF(v_partner_code, '') IS NULL THEN
        RAISE EXCEPTION 'Se requiere el identificador de solicitud y el código de socio';
    END IF;
    IF p_client_phone IS NULL OR p_client_phone !~ '^[0-9]{10}$' THEN
        RAISE EXCEPTION 'El teléfono debe tener 10 dígitos';
    END IF;
    IF v_name IS NULL OR LENGTH(v_name) NOT BETWEEN 2 AND 100
       OR v_name ~ '[[:cntrl:]]' OR v_name !~ '[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]' THEN
        RAISE EXCEPTION 'Nombre inválido';
    END IF;
    IF v_service IS NULL OR LENGTH(v_service) NOT BETWEEN 2 AND 120
       OR v_service ~ '[[:cntrl:]]' OR v_service !~ '[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]' THEN
        RAISE EXCEPTION 'Trámite inválido';
    END IF;

    -- Serializar reintentos antes de tomar el candado diario del generador.
    -- La variante con dos enteros usa un espacio distinto al candado diario.
    PERFORM pg_advisory_xact_lock(1, hashtext(p_request_id::TEXT));
    SELECT f.folio, p.name INTO v_folio, v_partner_name
    FROM public.referral_folios AS f
    JOIN public.partners AS p ON p.id = f.partner_id
    WHERE f.qr_request_id = p_request_id AND f.partner_code = v_partner_code;

    IF NOT FOUND THEN
        IF EXISTS (SELECT 1 FROM public.referral_folios WHERE qr_request_id = p_request_id) THEN
            RAISE EXCEPTION 'Solicitud incompatible con el socio';
        END IF;
        v_created := public.create_partner_folio(v_partner_code, v_service, v_name);
        UPDATE public.referral_folios
        SET qr_request_id = p_request_id, client_phone = p_client_phone
        WHERE id = (v_created->>'id')::UUID
        RETURNING folio INTO STRICT v_folio;
        v_partner_name := v_created->>'partner_name';
    END IF;

    RETURN jsonb_build_object('ok', TRUE, 'folio', v_folio, 'partner_name', v_partner_name);
END;
$$;

REVOKE ALL ON FUNCTION public.create_qr_prospect(TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_qr_prospect(TEXT, TEXT, TEXT, TEXT, UUID) TO anon, authenticated;

-- La lista tiene datos personales; solo la consulta un administrador autenticado.
DROP FUNCTION IF EXISTS public.list_public_wash_prospects();
CREATE OR REPLACE FUNCTION public.list_public_wash_prospects()
RETURNS TABLE(prefolio TEXT, client_folio TEXT, created_at TIMESTAMPTZ, client_name TEXT, client_phone TEXT, service_interest TEXT, status TEXT)
LANGUAGE PLPGSQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    RETURN QUERY SELECT COALESCE(f.prefolio, f.folio),
        CASE WHEN f.prefolio IS NOT NULL AND f.folio <> f.prefolio THEN f.folio ELSE NULL END,
        f.created_at, f.client_name, f.client_phone, f.service_interest, f.status
    FROM public.referral_folios AS f
    WHERE f.partner_code = 'AL1' AND f.qr_request_id IS NOT NULL
    ORDER BY f.created_at DESC
    LIMIT 200;
END;
$$;

REVOKE ALL ON FUNCTION public.list_public_wash_prospects() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_wash_prospects() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_qr_prospect(
    p_folio_id UUID, p_client_name TEXT, p_client_phone TEXT,
    p_service TEXT, p_status TEXT
) RETURNS JSONB
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF p_client_name IS NULL OR LENGTH(TRIM(p_client_name)) NOT BETWEEN 2 AND 100
       OR p_client_name ~ '[[:cntrl:]]' OR p_client_name !~ '[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]' THEN
        RAISE EXCEPTION 'Nombre inválido';
    END IF;
    IF p_client_phone IS NULL OR p_client_phone !~ '^[0-9]{10}$' THEN
        RAISE EXCEPTION 'Teléfono inválido';
    END IF;
    IF p_service IS NULL OR LENGTH(TRIM(p_service)) NOT BETWEEN 2 AND 120
       OR p_service ~ '[[:cntrl:]]' OR p_service !~ '[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]' THEN
        RAISE EXCEPTION 'Trámite inválido';
    END IF;
    IF p_status NOT IN ('generado','contactado','en_proceso','no_concretado') THEN
        RAISE EXCEPTION 'Estado inválido o de cierre automático';
    END IF;

    SELECT * INTO STRICT f FROM public.referral_folios
    WHERE id = p_folio_id AND partner_code = 'AL1' AND qr_request_id IS NOT NULL FOR UPDATE;
    IF f.status = 'concluido' OR f.redeemed_at IS NOT NULL THEN
        RAISE EXCEPTION 'Los registros concluidos o canjeados no se pueden editar';
    END IF;
    IF p_client_phone IS DISTINCT FROM f.client_phone AND f.status <> 'generado' THEN
        RAISE EXCEPTION 'El teléfono solo se puede corregir antes de contactar al prospecto';
    END IF;

    UPDATE public.referral_folios SET
        client_name = TRIM(p_client_name), client_phone = p_client_phone,
        service_interest = TRIM(p_service), status = p_status
    WHERE id = f.id RETURNING * INTO f;
    RETURN jsonb_build_object('ok', TRUE, 'id', f.id, 'status', f.status);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_update_qr_prospect(UUID,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_qr_prospect(UUID,TEXT,TEXT,TEXT,TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_delete_qr_prospects(p_ids UUID[])
RETURNS INTEGER
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF p_ids IS NULL OR CARDINALITY(p_ids) = 0 OR CARDINALITY(p_ids) > 2000 THEN
        RAISE EXCEPTION 'Selección inválida';
    END IF;

    DELETE FROM public.referral_folios AS f
    WHERE f.id = ANY(p_ids)
      AND f.partner_code = 'AL1'
      AND f.qr_request_id IS NOT NULL
      AND f.status <> 'concluido'
      AND f.commission_paid = FALSE
      AND f.concluded_at IS NULL
      AND f.redeemed_at IS NULL;

    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_delete_qr_prospects(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_qr_prospects(UUID[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
