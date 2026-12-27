-- Ejecutar después de supabase-qr-prospectos.sql, supabase-prefolios.sql
-- y supabase-automation.sql. Cierre manual desde Spotlight para Auto Lavado.
BEGIN;

-- El gestor puede cerrar manualmente sin falsificar los eventos de WhatsApp
-- o banco. Esta bitácora identifica al usuario que confirmó el cierre.
CREATE TABLE IF NOT EXISTS private.wash_manager_closures (
    folio_id UUID PRIMARY KEY REFERENCES public.referral_folios(id) ON DELETE CASCADE,
    closed_by UUID NOT NULL REFERENCES auth.users(id),
    closed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON private.wash_manager_closures FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS private.wash_manager_reissues (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    folio_id UUID NOT NULL REFERENCES public.referral_folios(id) ON DELETE CASCADE,
    reissued_by UUID NOT NULL REFERENCES auth.users(id),
    previous_link_hash BYTEA,
    previous_card_path TEXT,
    reissued_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON private.wash_manager_reissues FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE private.wash_manager_reissues ADD COLUMN IF NOT EXISTS previous_card_path TEXT;
CREATE TABLE IF NOT EXISTS private.wash_manager_card_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    folio_id UUID NOT NULL REFERENCES public.referral_folios(id) ON DELETE CASCADE,
    attached_by UUID NOT NULL REFERENCES auth.users(id),
    object_path TEXT NOT NULL,
    attached_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON private.wash_manager_card_attachments FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS private.wash_manager_lookup_limits (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    window_started_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL
);
REVOKE ALL ON private.wash_manager_lookup_limits FROM PUBLIC, anon, authenticated, service_role;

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

INSERT INTO storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
VALUES ('gestoery-client-cards-private', 'gestoery-client-cards-private', false, 1048576, ARRAY['image/png'])
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, public = FALSE, file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
DROP POLICY IF EXISTS gestoery_manager_card_upload ON storage.objects;
CREATE POLICY gestoery_manager_card_upload ON storage.objects
    FOR INSERT TO authenticated WITH CHECK (
        bucket_id = 'gestoery-client-cards-private' AND private.can_finalize_wash()
        AND name LIKE auth.uid()::TEXT || '/%'
    );
DROP POLICY IF EXISTS gestoery_manager_card_read ON storage.objects;
DROP POLICY IF EXISTS gestoery_manager_card_delete ON storage.objects;
-- Storage exige SELECT y DELETE para limpiar una carga fallida. Las imágenes
-- ya vinculadas quedan reservadas al servicio que firma el envío.
CREATE OR REPLACE FUNCTION private.can_clean_wash_card(p_name TEXT) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT private.can_finalize_wash() AND p_name LIKE auth.uid()::TEXT || '/%'
        AND NOT EXISTS (SELECT FROM private.wash_manager_card_attachments WHERE object_path = p_name);
$$;
REVOKE ALL ON FUNCTION private.can_clean_wash_card(TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION private.can_clean_wash_card(TEXT) TO authenticated;
CREATE OR REPLACE FUNCTION private.can_read_active_wash_card(p_name TEXT) RETURNS BOOLEAN
LANGUAGE SQL STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
    SELECT public.is_admin() AND EXISTS (
        SELECT FROM public.wash_outbox w
        JOIN public.referral_folios f ON f.id = w.folio_id
        JOIN public.partners p ON p.id = f.partner_id AND p.active
        WHERE w.card_image_path = p_name AND f.status = 'concluido'
          AND f.partner_code = 'AL1' AND f.qr_request_id IS NOT NULL
          AND f.redeemed_at IS NULL AND f.expires_at > now()
    );
$$;
REVOKE ALL ON FUNCTION private.can_read_active_wash_card(TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION private.can_read_active_wash_card(TEXT) TO authenticated;
CREATE POLICY gestoery_manager_card_read ON storage.objects
    FOR SELECT TO authenticated USING (
        bucket_id = 'gestoery-client-cards-private' AND (private.can_clean_wash_card(name) OR private.can_read_active_wash_card(name))
    );
CREATE POLICY gestoery_manager_card_delete ON storage.objects
    FOR DELETE TO authenticated USING (
        bucket_id = 'gestoery-client-cards-private' AND private.can_clean_wash_card(name)
    );

CREATE OR REPLACE FUNCTION private.guard_wash_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.status = 'concluido' AND (TG_OP = 'INSERT' OR OLD.status <> 'concluido')
       AND (NEW.whatsapp_at IS NULL OR NEW.paid_at IS NULL OR NEW.completed_at IS NULL)
       AND NOT EXISTS (SELECT FROM private.wash_manager_closures WHERE folio_id = NEW.id) THEN
        RAISE EXCEPTION 'Faltan confirmaciones para concluir';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.redeemed_at IS NOT NULL AND
        (NEW.redeemed_at, NEW.redeemed_by, NEW.redeem_method) IS DISTINCT FROM
        (OLD.redeemed_at, OLD.redeemed_by, OLD.redeem_method) THEN
        RAISE EXCEPTION 'Canje irreversible';
    END IF;
    RETURN NEW;
END;
$$;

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
    IF p_prefolio IS NULL OR UPPER(BTRIM(p_prefolio)) !~ '^PRO[0-9]{8,9}$' THEN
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

CREATE OR REPLACE FUNCTION public.admin_complete_wash_prospect(p_prefolio TEXT)
RETURNS JSONB
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
    partner public.partners%ROWTYPE;
    ticket_token TEXT;
    card_pending BOOLEAN := FALSE;
    card_required BOOLEAN := FALSE;
    card_path TEXT;
    finished_at TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF NOT private.can_finalize_wash() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF p_prefolio IS NULL OR UPPER(BTRIM(p_prefolio)) !~ '^PRO[0-9]{8,9}$' THEN
        RAISE EXCEPTION 'Escribe un folio PRO válido';
    END IF;
    SELECT * INTO f FROM public.referral_folios
    WHERE prefolio = UPPER(BTRIM(p_prefolio))
      AND partner_code = 'AL1' AND qr_request_id IS NOT NULL
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No encontramos ese prospecto'; END IF;
    IF f.redeemed_at IS NOT NULL THEN RAISE EXCEPTION 'El pase ya fue canjeado'; END IF;
    IF f.status = 'no_concretado' THEN RAISE EXCEPTION 'El registro está marcado como no concretado'; END IF;
    IF f.status = 'concluido' THEN
        SELECT CASE WHEN card_image_required AND card_image_path IS NULL THEN token END, card_image_required, card_image_path
            INTO ticket_token, card_required, card_path
        FROM public.wash_outbox WHERE folio_id = f.id FOR UPDATE;
        -- Una confirmación repetida nunca sustituye un enlace previo ni reenvía.
        IF NOT COALESCE(card_required, FALSE) THEN
            ticket_token := NULL;
        END IF;
        card_pending := COALESCE(card_required AND card_path IS NULL AND ticket_token IS NOT NULL, FALSE);
        RETURN jsonb_build_object('ok', TRUE, 'already_completed', TRUE,
            'prefolio', f.prefolio, 'client_folio', f.folio,
            'client_name', f.client_name, 'client_phone', f.client_phone,
            'service_interest', f.service_interest, 'expires_at', f.expires_at,
            'ticket_token', ticket_token, 'card_pending', COALESCE(card_pending, FALSE));
    END IF;
    SELECT * INTO STRICT partner FROM public.partners WHERE id = f.partner_id AND active;

    INSERT INTO private.wash_manager_closures(folio_id, closed_by)
    VALUES (f.id, auth.uid()) ON CONFLICT (folio_id) DO NOTHING;

    UPDATE public.referral_folios SET
        status = 'concluido', completed_at = COALESCE(completed_at, finished_at),
        concluded_at = COALESCE(concluded_at, finished_at),
        expires_at = COALESCE(expires_at, finished_at + MAKE_INTERVAL(days => partner.validity_days))
    WHERE id = f.id RETURNING * INTO f;

    IF f.folio IS DISTINCT FROM 'CL' || SUBSTRING(f.prefolio FROM 4) THEN
        RAISE EXCEPTION 'Falta la migración de prefolios';
    END IF;
    INSERT INTO public.wash_outbox(folio_id, folio, client_name, phone, token,
        card_image_required, expires_at, promo_terms)
    VALUES (f.id, f.folio, f.client_name, '52' || f.client_phone,
        REPLACE(gen_random_uuid()::TEXT || gen_random_uuid()::TEXT, '-', ''), TRUE, f.expires_at, partner.promo_terms)
    ON CONFLICT (folio_id) DO NOTHING
    RETURNING token INTO ticket_token;
    IF ticket_token IS NULL THEN
        SELECT token INTO ticket_token FROM public.wash_outbox WHERE folio_id = f.id;
    END IF;

    RETURN jsonb_build_object('ok', TRUE, 'already_completed', FALSE,
        'prefolio', f.prefolio, 'client_folio', f.folio,
        'client_name', f.client_name, 'client_phone', f.client_phone,
        'service_interest', f.service_interest, 'expires_at', f.expires_at,
        'ticket_token', ticket_token, 'card_pending', TRUE);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reissue_wash_pass(p_prefolio TEXT)
RETURNS JSONB
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
    partner public.partners%ROWTYPE;
    fresh_token TEXT := REPLACE(gen_random_uuid()::TEXT || gen_random_uuid()::TEXT, '-', '');
    existing_lock TIMESTAMPTZ;
    previous_hash BYTEA;
    previous_card_path TEXT;
BEGIN
    IF NOT private.can_finalize_wash() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF NOT EXISTS (SELECT FROM public.profiles AS profile WHERE profile.user_id = auth.uid()
        AND profile.status = 'active' AND role IN ('owner', 'admin')) THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF p_prefolio IS NULL OR UPPER(BTRIM(p_prefolio)) !~ '^PRO[0-9]{8,9}$' THEN
        RAISE EXCEPTION 'Escribe un folio PRO válido';
    END IF;
    SELECT * INTO f FROM public.referral_folios
    WHERE prefolio = UPPER(BTRIM(p_prefolio))
      AND partner_code = 'AL1' AND qr_request_id IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No encontramos ese expediente'; END IF;
    IF f.status <> 'concluido' THEN
        RAISE EXCEPTION 'Solo se puede recuperar el pase de un cliente concluido';
    END IF;
    IF f.redeemed_at IS NOT NULL THEN RAISE EXCEPTION 'El pase ya fue canjeado'; END IF;
    IF f.expires_at IS NULL OR f.expires_at <= clock_timestamp() THEN
        RAISE EXCEPTION 'La vigencia del pase terminó';
    END IF;
    SELECT locked_until, link_hash, card_image_path
        INTO existing_lock, previous_hash, previous_card_path FROM public.wash_outbox
    WHERE folio_id = f.id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El expediente no tiene un pase emitido';
    END IF;
    IF existing_lock > clock_timestamp() THEN
        RAISE EXCEPTION 'El WhatsApp ya está en proceso de envío. Intenta recuperar el QR en un minuto.';
    END IF;
    SELECT * INTO STRICT partner FROM public.partners WHERE id = f.partner_id AND active;
    INSERT INTO public.wash_outbox(folio_id, folio, client_name, phone, token,
        sent_at, attempts, last_error, locked_until, provider_id, delivery_status,
        card_image_required, card_image_path, expires_at, promo_terms)
    VALUES (f.id, f.folio, f.client_name, '52' || f.client_phone, fresh_token,
        NULL, 0, NULL, NULL, NULL, NULL, TRUE, NULL, f.expires_at, partner.promo_terms)
    ON CONFLICT (folio_id) DO UPDATE SET
        folio = EXCLUDED.folio, client_name = EXCLUDED.client_name,
        phone = EXCLUDED.phone, token = EXCLUDED.token, sent_at = NULL,
        attempts = 0, last_error = NULL, locked_until = NULL,
        provider_id = NULL, delivery_status = NULL,
        card_image_required = TRUE, card_image_path = NULL,
        expires_at = EXCLUDED.expires_at, promo_terms = EXCLUDED.promo_terms
    RETURNING token INTO fresh_token;
    DELETE FROM private.wash_qr WHERE folio_id = f.id;
    INSERT INTO private.wash_manager_reissues(folio_id, reissued_by, previous_link_hash, previous_card_path)
    VALUES (f.id, auth.uid(), previous_hash, previous_card_path);
    RETURN jsonb_build_object('ok', TRUE, 'prefolio', f.prefolio,
        'client_folio', f.folio, 'client_name', f.client_name,
        'service_interest', f.service_interest, 'expires_at', f.expires_at,
        'ticket_token', fresh_token, 'card_pending', TRUE);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_attach_wash_card(
    p_prefolio TEXT, p_ticket_token TEXT, p_object_path TEXT
) RETURNS JSONB
LANGUAGE PLPGSQL SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
    outbox_id UUID;
BEGIN
    IF NOT private.can_finalize_wash() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    IF p_prefolio IS NULL OR UPPER(BTRIM(p_prefolio)) !~ '^PRO[0-9]{8,9}$'
       OR p_ticket_token IS NULL OR p_ticket_token !~ '^[0-9a-f]{64}$'
       OR p_object_path IS NULL OR p_object_path !~ ('^' || auth.uid()::TEXT || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$') THEN
        RAISE EXCEPTION 'Datos de tarjeta inválidos';
    END IF;
    SELECT * INTO f FROM public.referral_folios
    WHERE prefolio = UPPER(BTRIM(p_prefolio))
      AND partner_code = 'AL1' AND qr_request_id IS NOT NULL FOR UPDATE;
    IF NOT FOUND OR f.status <> 'concluido' OR f.redeemed_at IS NOT NULL
       OR f.expires_at IS NULL OR f.expires_at <= clock_timestamp() THEN
        RAISE EXCEPTION 'El pase ya no está disponible';
    END IF;
    IF NOT EXISTS (SELECT FROM public.partners WHERE id = f.partner_id AND active) THEN
        RAISE EXCEPTION 'El socio asociado al pase está inactivo';
    END IF;
    IF NOT private.can_clean_wash_card(p_object_path) OR NOT EXISTS (SELECT FROM storage.objects
        WHERE bucket_id = 'gestoery-client-cards-private' AND name = p_object_path) THEN
        RAISE EXCEPTION 'No encontramos la imagen privada de la tarjeta';
    END IF;
    UPDATE public.wash_outbox SET card_image_path = p_object_path
    WHERE folio_id = f.id AND token = p_ticket_token
      AND sent_at IS NULL AND card_image_required AND card_image_path IS NULL
    RETURNING id INTO outbox_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'El enlace cambió o el mensaje ya fue procesado'; END IF;
    INSERT INTO private.wash_manager_card_attachments(folio_id, attached_by, object_path)
    VALUES (f.id, auth.uid(), p_object_path);
    RETURN jsonb_build_object('ok', TRUE, 'folio', f.folio, 'queued', TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_find_wash_prospect(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_search_wash_passes(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_complete_wash_prospect(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_reissue_wash_pass(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_attach_wash_card(TEXT,TEXT,TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_find_wash_prospect(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_search_wash_passes(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_complete_wash_prospect(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reissue_wash_pass(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_attach_wash_card(TEXT,TEXT,TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
