-- El QR impreso de la tarjeta canjea una sola vez el pase vigente.
-- La sesión activa de Autolavado, la sucursal AL1, el vencimiento y el estado
-- de redención se validan en PostgreSQL bajo bloqueo del folio.
BEGIN;

CREATE OR REPLACE FUNCTION public.redeem_wash_card(p_ticket_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    cashier public.profiles%ROWTYPE;
    f public.referral_folios%ROWTYPE;
    partner_name TEXT;
    ts TIMESTAMPTZ;
BEGIN
    SELECT * INTO cashier
    FROM public.profiles
    WHERE user_id = auth.uid()
      AND status = 'active'
      AND (role = 'standard' OR role IN ('owner', 'admin') OR (role = 'cajero' AND partner_id IS NOT NULL))
    FOR SHARE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'UNAUTHORIZED', 'message', 'Se requiere una cuenta activa autorizada para Autolavado');
    END IF;

    IF p_ticket_token IS NULL OR p_ticket_token !~ '^[0-9a-fA-F]{64}$' THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'BAD_REQUEST', 'message', 'El QR de la tarjeta no es válido');
    END IF;

    SELECT r.* INTO f
    FROM public.referral_folios AS r
    JOIN public.wash_outbox AS w ON w.folio_id = r.id
    WHERE w.link_hash = sha256(convert_to(lower(p_ticket_token), 'UTF8'))
    FOR UPDATE OF r;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'NOT_FOUND', 'message', 'No encontramos un pase de lavado asociado a esta tarjeta');
    END IF;

    IF (cashier.role = 'cajero' AND cashier.partner_id IS DISTINCT FROM f.partner_id)
       OR (cashier.role = 'standard' AND f.partner_code IS DISTINCT FROM 'AL1') THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'WRONG_PARTNER', 'message', 'Este pase pertenece a otra sucursal');
    END IF;

    SELECT p.name INTO partner_name
    FROM public.partners AS p
    WHERE p.id = CASE WHEN cashier.role = 'standard' THEN f.partner_id ELSE COALESCE(cashier.partner_id, f.partner_id) END
      AND p.active
    FOR SHARE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'INACTIVE_PARTNER', 'message', 'La sucursal no está activa');
    END IF;

    IF f.redeemed_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'ALREADY_REDEEMED', 'message', 'Este cupón ya fue utilizado', 'folio', f.folio, 'redeemed_at', f.redeemed_at);
    END IF;

    ts := clock_timestamp();
    IF f.status <> 'concluido'
       OR ((f.whatsapp_at IS NULL OR f.paid_at IS NULL OR f.completed_at IS NULL)
           AND NOT EXISTS (SELECT FROM private.wash_manager_closures AS c WHERE c.folio_id = f.id))
       OR f.expires_at IS NULL OR f.expires_at <= ts THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'EXPIRED', 'message', 'El pase no está vigente');
    END IF;

    UPDATE public.referral_folios
    SET redeemed_at = ts, redeemed_by = cashier.user_id, redeem_method = 'qr'
    WHERE id = f.id AND redeemed_at IS NULL
    RETURNING * INTO f;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', FALSE, 'code', 'ALREADY_REDEEMED', 'message', 'Este cupón ya fue utilizado');
    END IF;

    RETURN jsonb_build_object(
        'ok', TRUE,
        'code', 'VALID_REDEEMED_CARD',
        'message', 'Lavado autorizado',
        'folio', f.folio,
        'client_name', f.client_name,
        'partner_name', partner_name,
        'service_interest', f.service_interest,
        'redeemed_at', f.redeemed_at,
        'redeem_method', 'qr'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_wash_card(TEXT) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_wash_card(TEXT) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
