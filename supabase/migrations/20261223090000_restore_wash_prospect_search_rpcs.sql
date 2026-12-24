-- Restore authenticated wash prospect lookup and recovery RPCs.
CREATE OR REPLACE FUNCTION public.admin_find_wash_prospect(p_prefolio TEXT)
RETURNS JSONB
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
    ticket_token TEXT;
    card_pending BOOLEAN := FALSE;
    card_required BOOLEAN := FALSE;
    lookup_attempts INTEGER;
    lookup_window TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF NOT private.can_finalize_wash() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext(auth.uid()::TEXT));
    INSERT INTO private.wash_manager_lookup_limits(user_id, window_started_at, attempts)
    VALUES (auth.uid(), lookup_window, 1)
    ON CONFLICT (user_id) DO UPDATE SET
        window_started_at = CASE
            WHEN private.wash_manager_lookup_limits.window_started_at < lookup_window - INTERVAL '15 minutes'
            THEN lookup_window ELSE private.wash_manager_lookup_limits.window_started_at END,
        attempts = CASE
            WHEN private.wash_manager_lookup_limits.window_started_at < lookup_window - INTERVAL '15 minutes'
            THEN 1 ELSE private.wash_manager_lookup_limits.attempts + 1 END
    RETURNING attempts INTO lookup_attempts;
    IF lookup_attempts > 30 THEN RAISE EXCEPTION 'Demasiadas consultas. Intenta de nuevo en 15 minutos.'; END IF;
    IF p_prefolio IS NULL OR UPPER(BTRIM(p_prefolio)) !~ '^PRO[0-9]{8}$' THEN
        RAISE EXCEPTION 'Escribe un folio PRO válido';
    END IF;
    SELECT * INTO f FROM public.referral_folios
    WHERE prefolio = UPPER(BTRIM(p_prefolio))
      AND partner_code = 'AL1' AND qr_request_id IS NOT NULL;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND'); END IF;
    SELECT CASE WHEN card_image_required AND card_image_path IS NULL THEN token END, card_image_required,
        (card_image_required AND card_image_path IS NULL AND token IS NOT NULL)
        INTO ticket_token, card_required, card_pending FROM public.wash_outbox WHERE folio_id = f.id;
    RETURN jsonb_build_object(
        'ok', TRUE, 'prefolio', f.prefolio, 'client_folio',
        CASE WHEN f.folio <> f.prefolio THEN f.folio ELSE NULL END,
        'client_name', f.client_name, 'client_phone', f.client_phone,
        'service_interest', f.service_interest, 'status', f.status,
        'created_at', f.created_at, 'completed_at', f.completed_at,
        'expires_at', f.expires_at, 'redeemed_at', f.redeemed_at,
        'ticket_token', ticket_token, 'card_pending', COALESCE(card_pending, FALSE),
        'card_required', COALESCE(card_required, FALSE),
        'can_complete', f.status NOT IN ('concluido','no_concretado')
            AND f.redeemed_at IS NULL,
        'whatsapp_confirmed', f.whatsapp_at IS NOT NULL,
        'payment_confirmed', f.paid_at IS NOT NULL
    );
END;
$$;

DROP FUNCTION IF EXISTS public.admin_search_wash_passes(TEXT);
CREATE OR REPLACE FUNCTION public.admin_search_wash_passes(p_query TEXT)
RETURNS TABLE(
    prefolio TEXT, client_folio TEXT, client_name TEXT, client_phone TEXT,
    service_interest TEXT, status TEXT, completed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ, redeemed_at TIMESTAMPTZ, delivery_status TEXT, card_image_path TEXT
)
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    q TEXT := BTRIM(COALESCE(p_query, ''));
    digits TEXT := REGEXP_REPLACE(COALESCE(p_query, ''), '[^0-9]', '', 'g');
    pattern TEXT := '%' || REPLACE(REPLACE(REPLACE(BTRIM(COALESCE(p_query, '')), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%';
BEGIN
    IF NOT EXISTS (SELECT FROM public.profiles AS profile WHERE profile.user_id = auth.uid()
        AND profile.status = 'active' AND role IN ('owner', 'admin')) THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF LENGTH(q) < 2 THEN RAISE EXCEPTION 'Escribe al menos dos caracteres'; END IF;
    RETURN QUERY
    SELECT COALESCE(f.prefolio, f.folio),
        CASE WHEN f.prefolio IS NOT NULL AND f.folio <> f.prefolio THEN f.folio ELSE NULL END,
        f.client_name, f.client_phone, f.service_interest, f.status,
        f.completed_at, f.expires_at, f.redeemed_at, w.delivery_status,
        CASE WHEN w.card_image_path IS NOT NULL AND private.can_read_active_wash_card(w.card_image_path)
             THEN w.card_image_path END
    FROM public.referral_folios AS f
    LEFT JOIN public.wash_outbox AS w ON w.folio_id = f.id
    WHERE f.partner_code = 'AL1' AND f.qr_request_id IS NOT NULL
      AND (f.prefolio ILIKE pattern ESCAPE E'\\'
        OR f.folio ILIKE pattern ESCAPE E'\\'
        OR f.client_name ILIKE pattern ESCAPE E'\\'
        OR f.service_interest ILIKE pattern ESCAPE E'\\'
        OR (LENGTH(digits) >= 3 AND REGEXP_REPLACE(f.client_phone, '[^0-9]', '', 'g') LIKE '%' || digits || '%'))
    ORDER BY f.created_at DESC
    LIMIT 50;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_find_wash_prospect(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_search_wash_passes(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_find_wash_prospect(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_search_wash_passes(TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';
