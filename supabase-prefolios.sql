-- Ejecutar después de supabase-qr-prospectos.sql. No se reinician las series.
-- Al convertir un prospecto histórico se conserva el código entregado como prefolio.
BEGIN;
ALTER TABLE public.referral_folios ADD COLUMN IF NOT EXISTS prefolio TEXT;
-- Conservar también los clientes anteriores que vuelvan a un estado de prospecto.
ALTER TABLE public.referral_folios ADD COLUMN IF NOT EXISTS folio_historico_fijo BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.referral_folios ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
UPDATE public.referral_folios SET folio_historico_fijo = TRUE
WHERE prefolio IS NULL AND NOT folio_historico_fijo
  AND (status IN ('en_proceso', 'concluido') OR concluded_at IS NOT NULL OR folio ~* '^CL[0-9]{4}$');

CREATE UNIQUE INDEX IF NOT EXISTS referral_folios_prefolio_uidx
    ON public.referral_folios (prefolio) WHERE prefolio IS NOT NULL;

CREATE SCHEMA IF NOT EXISTS private;
-- Las reservas sobreviven al borrado del expediente y a nuevas migraciones.
-- La clave única arbitra altas concurrentes y reserva el par PRO/CL.
CREATE TABLE IF NOT EXISTS private.referral_suffixes (
    suffix TEXT PRIMARY KEY CHECK (suffix ~ '^[0-9]{8,9}$')
);
REVOKE ALL ON private.referral_suffixes FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.referral_suffixes (suffix)
SELECT SUBSTRING(code FROM 4)
FROM public.referral_folios AS f
CROSS JOIN LATERAL (VALUES (f.folio), (f.prefolio)) AS codes(code)
WHERE code ~ '^(PRO|CL)[0-9]{8,9}$'
ON CONFLICT DO NOTHING;
CREATE SEQUENCE IF NOT EXISTS private.client_number MAXVALUE 99999999 NO CYCLE;
ALTER SEQUENCE private.client_number MAXVALUE 99999999;
REVOKE ALL ON SEQUENCE private.client_number FROM PUBLIC, anon, authenticated;

-- El trigger asigna números; los permisos de escritura siguen sujetos a RLS.
-- Al agotar una serie se rechaza la operación sin truncar ni reciclar códigos.
CREATE OR REPLACE FUNCTION private.assign_referral_codes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    day_code TEXT;
    candidate TEXT;
    n INTEGER;
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.folio_historico_fijo := FALSE;
        day_code := to_char(NEW.created_at AT TIME ZONE 'America/Mexico_City', 'DDMMYY');
        FOR n IN 100..999 LOOP
            candidate := day_code || lpad(n::text, 3, '0');
            INSERT INTO private.referral_suffixes (suffix) VALUES (candidate)
            ON CONFLICT DO NOTHING;
            EXIT WHEN FOUND;
            IF n = 999 THEN
                RAISE EXCEPTION 'Se agotaron los folios del día % en Ciudad de México (100 a 999)', day_code USING ERRCODE = 'P1001';
            END IF;
        END LOOP;
        NEW.prefolio := 'PRO' || candidate;
        NEW.folio := NEW.prefolio;
    ELSE
        NEW.folio_historico_fijo := OLD.folio_historico_fijo;
        NEW.prefolio := OLD.prefolio;
        NEW.folio := OLD.folio;
        IF OLD.prefolio IS NULL AND OLD.status IN ('generado', 'contactado', 'en_proceso')
           AND (NEW.status = 'concluido' OR (NEW.status IN ('contactado', 'en_proceso')
               AND NEW.partner_code = 'AL1' AND NEW.qr_request_id IS NOT NULL))
           AND NOT OLD.folio_historico_fijo THEN
            NEW.prefolio := OLD.folio;
        END IF;
    END IF;

    -- Al iniciar el trámite el prospecto ya es cliente. Conserva el mismo
-- consecutivo: PRO171226100 pasa a CL171226100; el PRO permanece visible.
    IF NEW.status IN ('generado', 'no_concretado')
       AND NEW.partner_code = 'AL1' AND NEW.qr_request_id IS NOT NULL
       AND NEW.prefolio ~ '^PRO[0-9]{8,9}$' THEN
        NEW.folio := NEW.prefolio;
    ELSIF NEW.status = 'concluido' OR (NEW.status IN ('contactado', 'en_proceso')
       AND NEW.partner_code = 'AL1' AND NEW.qr_request_id IS NOT NULL) THEN
        IF NEW.prefolio ~ '^PRO[0-9]{8,9}$' THEN
            IF EXISTS (SELECT FROM public.referral_folios
                WHERE folio = 'CL' || SUBSTRING(NEW.prefolio FROM 4) AND id <> NEW.id) THEN
                RAISE EXCEPTION 'El folio CL equivalente ya está asignado; revisa el expediente antes de concluir';
            END IF;
            NEW.folio := 'CL' || SUBSTRING(NEW.prefolio FROM 4);
        ELSIF NEW.folio = NEW.prefolio THEN
            LOOP
                candidate := lpad(nextval('private.client_number')::text, 8, '0');
                INSERT INTO private.referral_suffixes (suffix) VALUES (candidate)
                ON CONFLICT DO NOTHING;
                EXIT WHEN FOUND;
            END LOOP;
            NEW.folio := 'CL' || candidate;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.assign_referral_codes() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS assign_referral_codes ON public.referral_folios;
CREATE TRIGGER assign_referral_codes
    BEFORE INSERT OR UPDATE ON public.referral_folios
    FOR EACH ROW EXECUTE FUNCTION private.assign_referral_codes();

-- Restaurar el PRO visible en trámites abiertos que una migración anterior
-- hubiera convertido al confirmar la transferencia.
UPDATE public.referral_folios
SET folio = prefolio
WHERE prefolio ~ '^PRO[0-9]{8,9}$' AND status <> 'concluido' AND folio <> prefolio;

-- La respuesta pública conserva el código inicial incluso después de la conversión.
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
    SELECT COALESCE(f.prefolio, f.folio), p.name INTO v_folio, v_partner_name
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
        RETURNING COALESCE(prefolio, folio) INTO STRICT v_folio;
        v_partner_name := v_created->>'partner_name';
    END IF;

    RETURN jsonb_build_object('ok', TRUE, 'folio', v_folio, 'partner_name', v_partner_name);
END;
$$;

REVOKE ALL ON FUNCTION public.create_qr_prospect(TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_qr_prospect(TEXT, TEXT, TEXT, TEXT, UUID) TO anon, authenticated;

COMMIT;
