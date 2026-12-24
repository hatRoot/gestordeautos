-- Promover prospectos de Auto Lavado a cliente al pasar a En trámite.
-- Mantiene el prefolio PRO y deriva el folio CL con el mismo consecutivo.
BEGIN;
CREATE OR REPLACE FUNCTION private.assign_referral_codes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    day_code TEXT;
    candidate TEXT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.folio_historico_fijo := FALSE;
        day_code := to_char(NEW.created_at AT TIME ZONE 'America/Mexico_City', 'DDMMYY');
        FOR n IN 0..99 LOOP
            candidate := day_code || lpad(n::text, 2, '0');
            INSERT INTO private.referral_suffixes (suffix) VALUES (candidate)
            ON CONFLICT DO NOTHING;
            EXIT WHEN FOUND;
            IF n = 99 THEN
                RAISE EXCEPTION 'Se agotaron los folios del día % en Ciudad de México (00 a 99)', day_code USING ERRCODE = 'P1001';
            END IF;
        END LOOP;
        NEW.prefolio := 'PRO' || candidate;
        NEW.folio := NEW.prefolio;
    ELSE
        NEW.folio_historico_fijo := OLD.folio_historico_fijo;
        NEW.prefolio := OLD.prefolio;
        NEW.folio := OLD.folio;
        IF OLD.prefolio IS NULL AND OLD.status IN ('generado', 'contactado', 'en_proceso')
           AND (NEW.status = 'concluido' OR (NEW.status = 'en_proceso'
               AND NEW.partner_code = 'AL1' AND NEW.qr_request_id IS NOT NULL))
           AND NOT OLD.folio_historico_fijo THEN
            NEW.prefolio := OLD.folio;
        END IF;
    END IF;

    -- Al iniciar el trámite el prospecto ya es cliente. Conserva el mismo
    -- consecutivo: PRO17122600 pasa a CL17122600; el PRO permanece visible.
    IF NEW.status = 'concluido' OR (NEW.status = 'en_proceso'
       AND NEW.partner_code = 'AL1' AND NEW.qr_request_id IS NOT NULL) THEN
        IF NEW.prefolio ~ '^PRO[0-9]{8}$' THEN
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
UPDATE public.referral_folios
SET status = status
WHERE partner_code = 'AL1' AND qr_request_id IS NOT NULL
  AND status = 'en_proceso' AND prefolio ~ '^PRO[0-9]{8}$'
  AND folio = prefolio;
COMMIT;
