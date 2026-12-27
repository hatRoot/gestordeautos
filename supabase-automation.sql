-- Ejecutar como postgres tras supabase-rbac-active.sql y supabase-prefolios.sql.
-- El servicio valida firmas externas antes de invocar record_wash_event.
-- Los pases históricos sin las tres confirmaciones no son válidos aquí.
BEGIN;
ALTER TABLE public.referral_folios
    ADD COLUMN IF NOT EXISTS whatsapp_at timestamptz,
    ADD COLUMN IF NOT EXISTS paid_at timestamptz,
    ADD COLUMN IF NOT EXISTS completed_at timestamptz;

CREATE TABLE IF NOT EXISTS private.wash_events (
    source text NOT NULL,
    event_id text NOT NULL,
    folio_id uuid NOT NULL REFERENCES public.referral_folios(id),
    kind text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (source, event_id)
);
CREATE TABLE IF NOT EXISTS private.wash_qr (
    folio_id uuid PRIMARY KEY REFERENCES public.referral_folios(id),
    qr_token text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS private.wash_manager_closures (
    folio_id uuid PRIMARY KEY REFERENCES public.referral_folios(id) ON DELETE CASCADE,
    closed_by uuid NOT NULL REFERENCES auth.users(id),
    closed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON private.wash_events, private.wash_qr FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.wash_manager_closures FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.wash_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    folio_id uuid UNIQUE NOT NULL REFERENCES public.referral_folios(id),
    folio text NOT NULL,
    client_name text NOT NULL,
    phone text NOT NULL CHECK (phone ~ '^52[0-9]{10}$'),
    token text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    attempts int NOT NULL DEFAULT 0,
    last_error text,
    locked_until timestamptz,
    provider_id text UNIQUE,
    delivery_status text CHECK (delivery_status IN ('accepted','sent','delivered','read','failed','unknown')),
    card_image_path text,
    card_image_required boolean NOT NULL DEFAULT false,
    expires_at timestamptz,
    promo_terms text
);
ALTER TABLE public.wash_outbox ADD COLUMN IF NOT EXISTS card_image_path text;
ALTER TABLE public.wash_outbox ADD COLUMN IF NOT EXISTS card_image_required boolean NOT NULL DEFAULT false;
ALTER TABLE public.wash_outbox ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE public.wash_outbox ADD COLUMN IF NOT EXISTS promo_terms text;
ALTER TABLE public.wash_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wash_outbox FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE (sent_at, attempts, last_error, locked_until, provider_id, delivery_status)
    ON public.wash_outbox TO service_role;
DROP POLICY IF EXISTS wash_delivery ON public.wash_outbox;
CREATE POLICY wash_delivery ON public.wash_outbox TO service_role USING (true) WITH CHECK (true);

-- Toda escritura pasa por RPC. Las políticas antiguas de admin permitían incluso borrar canjes.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.referral_folios
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.referral_pass_secrets FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_partner_folio(text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_partner_folio(text,text,text) TO authenticated;
REVOKE ALL ON FUNCTION public.admin_regenerate_pass(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mark_pass_review_step(text,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_set_folio_status(
    p_folio_id uuid, p_status text, p_status_note text DEFAULT NULL,
    p_client_name text DEFAULT NULL, p_client_phone text DEFAULT NULL,
    p_service text DEFAULT NULL, p_review_confirmed boolean DEFAULT NULL,
    p_commission_paid boolean DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
BEGIN
    IF NOT public.is_admin() THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
    SELECT * INTO STRICT f FROM public.referral_folios WHERE id = p_folio_id FOR UPDATE;
    IF p_status IS DISTINCT FROM f.status AND p_status IS NOT NULL
       AND (p_status = 'concluido' OR f.status = 'concluido') THEN
        RAISE EXCEPTION 'El cierre es automático';
    END IF;
    IF p_client_phone IS NOT NULL AND p_client_phone IS DISTINCT FROM f.client_phone
       AND (NULLIF(f.client_phone,'') IS NOT NULL OR p_client_phone !~ '^[0-9]{10}$') THEN
        RAISE EXCEPTION 'El teléfono registrado no se puede sustituir';
    END IF;
    UPDATE public.referral_folios SET
        status = COALESCE(p_status,status), status_note = COALESCE(p_status_note,status_note),
        client_name = COALESCE(NULLIF(trim(p_client_name),''), client_name),
        client_phone = COALESCE(p_client_phone,client_phone),
        service_interest = COALESCE(NULLIF(trim(p_service),''), service_interest),
        review_confirmed = COALESCE(p_review_confirmed,review_confirmed),
        commission_paid = COALESCE(p_commission_paid,commission_paid),
        commission_paid_at = CASE WHEN p_commission_paid THEN COALESCE(commission_paid_at,now())
            WHEN NOT p_commission_paid THEN NULL ELSE commission_paid_at END
    WHERE id = p_folio_id RETURNING * INTO f;
    RETURN jsonb_build_object('ok',true,'folio',to_jsonb(f));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_set_folio_status(uuid,text,text,text,text,text,boolean,boolean)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_folio_status(uuid,text,text,text,text,text,boolean,boolean)
    TO authenticated;

-- Una conversión por webhook requiere evidencias; un cierre manual necesita su bitácora.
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
DROP TRIGGER IF EXISTS a_guard_wash_status ON public.referral_folios;
CREATE TRIGGER a_guard_wash_status BEFORE INSERT OR UPDATE ON public.referral_folios
    FOR EACH ROW EXECUTE FUNCTION private.guard_wash_status();

CREATE OR REPLACE FUNCTION public.record_wash_event(
    p_source text, p_event_id text, p_reference text, p_kind text, p_phone text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
    days int;
    duplicate_event boolean;
    issued boolean;
    ts timestamptz;
BEGIN
    IF p_source IS NULL OR p_kind IS NULL OR (p_source,p_kind) NOT IN
       (('meta','whatsapp'),('billing','paid'),('fulfillment','completed'))
       OR p_reference IS NULL OR p_reference !~ '^PRO[0-9]{8,9}$'
       OR NULLIF(trim(p_event_id),'') IS NULL OR length(p_event_id)>512 THEN
        RETURN jsonb_build_object('ok',false,'code','INVALID_EVENT');
    END IF;
    SELECT * INTO f FROM public.referral_folios WHERE prefolio=p_reference FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','NOT_FOUND'); END IF;
    IF f.status='no_concretado' THEN
        RETURN jsonb_build_object('ok',false,'code','CASE_CLOSED');
    END IF;
    IF p_kind='whatsapp' AND (p_phone IS NULL OR p_phone !~ '^[0-9]{10}$'
        OR p_phone IS DISTINCT FROM f.client_phone) THEN
        RETURN jsonb_build_object('ok',false,'code','PHONE_MISMATCH');
    END IF;
    SELECT validity_days INTO days FROM public.partners WHERE id=f.partner_id AND active FOR SHARE;
    IF NOT FOUND OR days <= 0 THEN RETURN jsonb_build_object('ok',false,'code','INACTIVE_PARTNER'); END IF;
    SELECT EXISTS(SELECT FROM public.wash_outbox WHERE folio_id=f.id) INTO issued;
    IF NOT issued AND (f.status='concluido' OR f.redeemed_at IS NOT NULL) THEN
        RETURN jsonb_build_object('ok',false,'code','LEGACY_PASS');
    END IF;
    ts := clock_timestamp();
    INSERT INTO private.wash_events(source,event_id,folio_id,kind,received_at)
      VALUES (p_source,p_event_id,f.id,p_kind,ts) ON CONFLICT DO NOTHING;
    duplicate_event := NOT FOUND;
    IF duplicate_event AND NOT EXISTS (SELECT FROM private.wash_events
        WHERE source=p_source AND event_id=p_event_id AND folio_id=f.id AND kind=p_kind) THEN
        RETURN jsonb_build_object('ok',false,'code','EVENT_CONFLICT');
    END IF;
    IF NOT duplicate_event THEN
        UPDATE public.referral_folios SET
            status=CASE WHEN status='concluido' THEN status
                WHEN p_kind='paid' THEN 'en_proceso'
                WHEN p_kind='whatsapp' AND status='generado' THEN 'contactado' ELSE status END,
            whatsapp_at=CASE WHEN p_kind='whatsapp' THEN COALESCE(whatsapp_at,ts) ELSE whatsapp_at END,
            paid_at=CASE WHEN p_kind='paid' THEN COALESCE(paid_at,ts) ELSE paid_at END,
            completed_at=CASE WHEN p_kind='completed' THEN COALESCE(completed_at,ts) ELSE completed_at END
        WHERE id=f.id RETURNING * INTO f;
        IF NOT issued AND f.whatsapp_at IS NOT NULL AND f.paid_at IS NOT NULL AND f.completed_at IS NOT NULL THEN
            UPDATE public.referral_folios SET status='concluido', concluded_at=ts,
                expires_at=ts + make_interval(days=>days)
            WHERE id=f.id RETURNING * INTO f;
            IF f.folio !~ '^CL[0-9]{8,9}$' THEN RAISE EXCEPTION 'Falta migración de prefolios'; END IF;
            INSERT INTO public.wash_outbox(folio_id,folio,client_name,phone,token)
            VALUES(f.id,f.folio,f.client_name,'52'||f.client_phone,
                replace(gen_random_uuid()::text||gen_random_uuid()::text,'-',''));
            issued := true;
        END IF;
    END IF;
    RETURN jsonb_build_object('ok',true,'duplicate',duplicate_event,'issued',issued,
        'folio',f.folio,'prefolio',f.prefolio);
END;
$$;
REVOKE ALL ON FUNCTION public.record_wash_event(text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_wash_event(text,text,text,text,text) TO service_role;

-- La vista usa los permisos del propietario de la vista y filtra por el usuario de la sesión.
CREATE OR REPLACE VIEW public.wash_delivery WITH (security_barrier=true) AS
    SELECT folio_id, delivery_status, sent_at, attempts
    FROM public.wash_outbox WHERE public.is_admin();
REVOKE ALL ON public.wash_delivery FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.wash_delivery TO authenticated;

-- Una sola fila por beneficio. Los QR antiguos no sirven en el protocolo de dos lecturas.
ALTER TABLE private.wash_qr
    ADD COLUMN IF NOT EXISTS device_hash bytea,
    ADD COLUMN IF NOT EXISTS nonce uuid,
    ADD COLUMN IF NOT EXISTS scanner uuid,
    ADD COLUMN IF NOT EXISTS challenge_hash bytea;

-- El envío requiere el enlace original hasta que Meta lo acepte.
ALTER TABLE public.wash_outbox ADD COLUMN IF NOT EXISTS link_hash bytea;
ALTER TABLE public.wash_outbox ALTER COLUMN token DROP NOT NULL;
CREATE OR REPLACE FUNCTION private.protect_wash_link() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NEW.token IS NOT NULL THEN
        NEW.link_hash := sha256(convert_to(NEW.token,'UTF8'));
        IF NEW.sent_at IS NOT NULL THEN NEW.token := NULL; END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS protect_wash_link ON public.wash_outbox;
CREATE TRIGGER protect_wash_link BEFORE INSERT OR UPDATE ON public.wash_outbox
    FOR EACH ROW EXECUTE FUNCTION private.protect_wash_link();
UPDATE public.wash_outbox SET token=token WHERE link_hash IS NULL;
ALTER TABLE public.wash_outbox ALTER COLUMN link_hash SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wash_link_hash ON public.wash_outbox(link_hash);

DROP FUNCTION IF EXISTS public.get_public_wash_pass(text);
DROP FUNCTION IF EXISTS public.redeem_wash_pass(text,text,text);
CREATE OR REPLACE FUNCTION public.get_public_wash_pass(p_token text, p_device text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    f public.referral_folios%ROWTYPE;
    p public.partners%ROWTYPE;
    q private.wash_qr%ROWTYPE;
    device bytea := sha256(convert_to(p_device,'UTF8'));
    visible text;
    ts timestamptz;
BEGIN
    IF p_device IS NULL OR p_device !~ '^[0-9a-f]{64}$' OR p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object('ok',false,'code','BAD_REQUEST');
    END IF;
    SELECT r.* INTO f FROM public.referral_folios r
        JOIN public.wash_outbox w ON w.folio_id=r.id
        WHERE w.link_hash=sha256(convert_to(p_token,'UTF8')) FOR UPDATE OF r;
    IF NOT FOUND OR f.status <> 'concluido'
       OR ((f.whatsapp_at IS NULL OR f.paid_at IS NULL OR f.completed_at IS NULL)
           AND NOT EXISTS (SELECT FROM private.wash_manager_closures WHERE folio_id = f.id)) THEN
        RETURN jsonb_build_object('ok',false,'code','NOT_FOUND','message','Pase no válido');
    END IF;
    SELECT * INTO p FROM public.partners WHERE id=f.partner_id AND active FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','INACTIVE_PARTNER'); END IF;
    ts := clock_timestamp();
    SELECT * INTO q FROM private.wash_qr WHERE folio_id=f.id;
    IF q.device_hash IS NOT NULL AND q.device_hash <> device THEN
        RETURN jsonb_build_object('ok',false,'code','DEVICE_MISMATCH');
    END IF;
    IF f.redeemed_at IS NULL AND f.expires_at > ts THEN
        IF q.nonce IS NULL OR q.expires_at <= ts
           OR (q.scanner IS NULL AND q.expires_at < ts + interval '10 seconds') THEN
            q.nonce := gen_random_uuid();
            q.expires_at := least(ts+interval '60 seconds',f.expires_at);
            q.scanner := NULL;
            q.qr_token := NULL;
        END IF;
        -- La caja solo conoce el valor mostrado. El secreto del navegador nunca se incluye en el QR.
        visible := encode(sha256(convert_to(q.nonce::text || ':' || p_device,'UTF8')),'hex');
        IF q.qr_token LIKE 'pending:%' THEN
            UPDATE private.wash_qr SET qr_token=encode(sha256(convert_to(visible,'UTF8')),'hex')
                WHERE folio_id=f.id;
        ELSIF q.qr_token IS NULL THEN
            INSERT INTO private.wash_qr(folio_id,device_hash,nonce,qr_token,expires_at)
            VALUES(f.id,device,q.nonce,encode(sha256(convert_to(visible,'UTF8')),'hex'),q.expires_at)
            ON CONFLICT (folio_id) DO UPDATE SET device_hash=excluded.device_hash,nonce=excluded.nonce,
                qr_token=excluded.qr_token,expires_at=excluded.expires_at,scanner=NULL,challenge_hash=NULL;
        END IF;
    END IF;
    RETURN jsonb_build_object('ok',true,'folio',f.folio,'client_name',f.client_name,
        'partner_name',p.name,'partner_code',p.code,'promo_terms',p.promo_terms,
        'service_interest',f.service_interest,'status',f.status,'concluded_at',f.concluded_at,
        'expires_at',f.expires_at,'redeemed_at',f.redeemed_at,'qr_token',visible,'scan_active',visible IS NOT NULL AND q.scanner IS NOT NULL,
        'qr_expires_at',q.expires_at,'server_time',ts);
END;
$$;
REVOKE ALL ON FUNCTION public.get_public_wash_pass(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_wash_pass(text,text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION private.wash_scan(
    p_token text, p_challenge text, starting boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    cashier public.profiles%ROWTYPE;
    q private.wash_qr%ROWTYPE;
    secret text;
    fingerprint text := encode(sha256(convert_to(p_token,'UTF8')),'hex');
    f public.referral_folios%ROWTYPE;
    partner_name text;
    ts timestamptz;
BEGIN
    SELECT * INTO cashier FROM public.profiles WHERE user_id=auth.uid()
        AND status='active' AND (
            role='standard' OR role IN ('owner','admin') OR (role='cajero' AND partner_id IS NOT NULL)
        ) FOR SHARE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok',false,'code','UNAUTHORIZED','message','Se requiere una cuenta activa autorizada para Autolavado');
    END IF;
    IF (NOT starting AND (p_challenge IS NULL OR p_challenge !~ '^[0-9a-f]{64}$'))
       OR p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object('ok',false,'code','BAD_REQUEST','message','Escanea el QR vigente');
    END IF;
    -- Mismo orden de bloqueo que al renovar el QR. Revalidar tras esperar el bloqueo.
    SELECT r.* INTO f FROM public.referral_folios r JOIN private.wash_qr w ON w.folio_id=r.id
       WHERE w.qr_token=fingerprint FOR UPDATE OF r;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','NOT_FOUND','message','QR no válido'); END IF;
    IF (cashier.role='cajero' AND cashier.partner_id IS DISTINCT FROM f.partner_id)
       OR (cashier.role='standard' AND f.partner_code IS DISTINCT FROM 'AL1') THEN
        RETURN jsonb_build_object('ok',false,'code','WRONG_PARTNER','message','Otra sucursal');
    END IF;
    SELECT name INTO partner_name FROM public.partners
    WHERE id=CASE WHEN cashier.role='standard' THEN f.partner_id ELSE COALESCE(cashier.partner_id,f.partner_id) END
      AND active FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','INACTIVE_PARTNER'); END IF;
    IF f.redeemed_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok',false,'code','ALREADY_REDEEMED','message','Pase ya canjeado',
            'redeemed_at',f.redeemed_at,'folio',f.folio);
    END IF;
    ts := clock_timestamp();
    IF f.status <> 'concluido'
       OR ((f.whatsapp_at IS NULL OR f.paid_at IS NULL OR f.completed_at IS NULL)
           AND NOT EXISTS (SELECT FROM private.wash_manager_closures WHERE folio_id = f.id))
       OR f.expires_at IS NULL OR f.expires_at <= ts THEN
        RETURN jsonb_build_object('ok',false,'code','EXPIRED','message','Pase no vigente');
    END IF;
    SELECT * INTO q FROM private.wash_qr WHERE folio_id=f.id;
    IF q.device_hash IS NULL OR q.qr_token IS DISTINCT FROM fingerprint OR q.expires_at<=ts THEN
        RETURN jsonb_build_object('ok',false,'code','QR_EXPIRED','message','Actualiza el QR del pase');
    END IF;
    IF starting THEN
        IF q.scanner IS NOT NULL THEN
            RETURN jsonb_build_object('ok',false,'code','SCAN_PENDING');
        END IF;
        secret := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
        -- El navegador calcula el segundo código con su secreto. Guardamos aquí
        -- un nonce nuevo y materializamos su huella al consultar el pase.
        UPDATE private.wash_qr SET scanner=cashier.user_id,nonce=gen_random_uuid(),
            challenge_hash=sha256(convert_to(secret,'UTF8')),qr_token='pending:'||gen_random_uuid()::text,
            expires_at=least(ts+interval '25 seconds',f.expires_at) WHERE folio_id=f.id;
        RETURN jsonb_build_object('ok',true,'code','SCAN_STARTED','challenge',secret);
    END IF;
    IF q.scanner IS DISTINCT FROM cashier.user_id OR
       q.challenge_hash IS DISTINCT FROM sha256(convert_to(p_challenge,'UTF8')) THEN
        RETURN jsonb_build_object('ok',false,'code','SCAN_MISMATCH');
    END IF;
    UPDATE public.referral_folios SET redeemed_at=ts, redeemed_by=cashier.user_id, redeem_method='qr'
        WHERE id=f.id AND redeemed_at IS NULL RETURNING * INTO STRICT f;
    RETURN jsonb_build_object('ok',true,'code','VALID_REDEEMED','message','Lavado autorizado',
        'folio',f.folio,'client_name',f.client_name,'partner_name',partner_name,
        'service_interest',f.service_interest,'concluded_at',f.concluded_at,'redeemed_at',f.redeemed_at,
        'redeem_method','qr');
END;
$$;
REVOKE ALL ON FUNCTION private.wash_scan(text,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.start_wash_scan(p_token text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT private.wash_scan(p_token,NULL,true);
$$;
CREATE OR REPLACE FUNCTION public.redeem_wash_pass(p_token text,p_challenge text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT private.wash_scan(p_token,p_challenge,false);
$$;
REVOKE ALL ON FUNCTION public.start_wash_scan(text), public.redeem_wash_pass(text,text)
    FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.start_wash_scan(text), public.redeem_wash_pass(text,text) TO authenticated;

-- El QR impreso de la tarjeta canjea una sola vez el pase vigente.
CREATE OR REPLACE FUNCTION public.redeem_wash_card(p_ticket_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    cashier public.profiles%ROWTYPE;
    f public.referral_folios%ROWTYPE;
    partner_name text;
    ts timestamptz;
BEGIN
    SELECT * INTO cashier FROM public.profiles WHERE user_id=auth.uid() AND status='active'
        AND (role='standard' OR role IN ('owner','admin') OR (role='cajero' AND partner_id IS NOT NULL)) FOR SHARE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok',false,'code','UNAUTHORIZED','message','Se requiere una cuenta activa autorizada para Autolavado');
    END IF;
    IF p_ticket_token IS NULL OR p_ticket_token !~ '^[0-9a-fA-F]{64}$' THEN
        RETURN jsonb_build_object('ok',false,'code','BAD_REQUEST','message','El QR de la tarjeta no es válido');
    END IF;
    SELECT r.* INTO f FROM public.referral_folios r JOIN public.wash_outbox w ON w.folio_id=r.id
        WHERE w.link_hash=sha256(convert_to(lower(p_ticket_token),'UTF8')) FOR UPDATE OF r;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok',false,'code','NOT_FOUND','message','No encontramos un pase de lavado asociado a esta tarjeta');
    END IF;
    IF (cashier.role='cajero' AND cashier.partner_id IS DISTINCT FROM f.partner_id)
       OR (cashier.role='standard' AND f.partner_code IS DISTINCT FROM 'AL1') THEN
        RETURN jsonb_build_object('ok',false,'code','WRONG_PARTNER','message','Este pase pertenece a otra sucursal');
    END IF;
    SELECT p.name INTO partner_name FROM public.partners p
        WHERE p.id=CASE WHEN cashier.role='standard' THEN f.partner_id ELSE COALESCE(cashier.partner_id,f.partner_id) END
          AND p.active FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','INACTIVE_PARTNER','message','La sucursal no está activa'); END IF;
    IF f.redeemed_at IS NOT NULL THEN
        RETURN jsonb_build_object('ok',false,'code','ALREADY_REDEEMED','message','Este cupón ya fue utilizado','folio',f.folio,'redeemed_at',f.redeemed_at);
    END IF;
    ts:=clock_timestamp();
    IF f.status<>'concluido'
       OR ((f.whatsapp_at IS NULL OR f.paid_at IS NULL OR f.completed_at IS NULL)
           AND NOT EXISTS (SELECT FROM private.wash_manager_closures c WHERE c.folio_id=f.id))
       OR f.expires_at IS NULL OR f.expires_at<=ts THEN
        RETURN jsonb_build_object('ok',false,'code','EXPIRED','message','El pase no está vigente');
    END IF;
    UPDATE public.referral_folios SET redeemed_at=ts,redeemed_by=cashier.user_id,redeem_method='qr'
        WHERE id=f.id AND redeemed_at IS NULL RETURNING * INTO f;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','ALREADY_REDEEMED','message','Este cupón ya fue utilizado'); END IF;
    RETURN jsonb_build_object('ok',true,'code','VALID_REDEEMED_CARD','message','Lavado autorizado',
        'folio',f.folio,'client_name',f.client_name,'partner_name',partner_name,
        'service_interest',f.service_interest,'redeemed_at',f.redeemed_at,'redeem_method','qr');
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_wash_card(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_wash_card(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
