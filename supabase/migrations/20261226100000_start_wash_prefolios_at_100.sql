-- Nuevos prefólios de Auto Lavado: DDMMAA + consecutivo diario 100..999.
-- Conserva intactos los códigos PRO/CL ya emitidos de ocho dígitos.
BEGIN;

ALTER TABLE private.referral_suffixes
    DROP CONSTRAINT IF EXISTS referral_suffixes_suffix_check;
ALTER TABLE private.referral_suffixes
    ADD CONSTRAINT referral_suffixes_suffix_check
    CHECK (suffix ~ '^[0-9]{8,9}$');

-- Aceptar el formato anterior (8 dígitos) y el nuevo (9) en los RPC existentes.
DO $migration$
DECLARE
    function_row RECORD;
    function_sql TEXT;
BEGIN
    FOR function_row IN
        SELECT p.oid
        FROM pg_proc AS p
        JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('public', 'private')
          AND p.prokind = 'f'
          AND p.prosrc LIKE '%[0-9]{8}%'
    LOOP
        function_sql := replace(pg_get_functiondef(function_row.oid), '[0-9]{8}', '[0-9]{8,9}');
        EXECUTE function_sql;
    END LOOP;
END;
$migration$;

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
                RAISE EXCEPTION 'Se agotaron los folios del día % en Ciudad de México (100 a 999)', day_code
                    USING ERRCODE = 'P1001';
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

    IF NEW.status IN ('generado', 'no_concretado')
       AND NEW.partner_code = 'AL1' AND NEW.qr_request_id IS NOT NULL
       AND NEW.prefolio ~ '^PRO[0-9]{8,9}$' THEN
        NEW.folio := NEW.prefolio;
    ELSIF NEW.status = 'concluido' OR (NEW.status = 'en_proceso'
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

COMMIT;
