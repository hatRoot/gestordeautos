-- Instalar después de configurar la función, la plantilla y Vault en el mismo proyecto.
-- Requiere pg_cron, pg_net y dos entradas de Vault. No pegar secretos aquí.
BEGIN;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM vault.decrypted_secrets WHERE name='gestoery_dispatch_secret'
                   AND length(decrypted_secret)>=32)
       OR NOT EXISTS (SELECT FROM vault.decrypted_secrets WHERE name='gestoery_project_url'
                   AND decrypted_secret ~ '^https://[a-z0-9]+[.]supabase[.]co$') THEN
        RAISE EXCEPTION 'Falta la URL o la clave de envío en Vault';
    END IF;
END $$;
SELECT cron.schedule('gestoery-wash-outbox','* * * * *', $job$
    SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='gestoery_project_url')
            || '/functions/v1/gestoery/dispatch',
        headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' ||
            (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='gestoery_dispatch_secret')),
        body := '{}'::jsonb,
        timeout_milliseconds := 55000
    ) WHERE EXISTS (
        SELECT FROM public.wash_outbox WHERE sent_at IS NULL AND attempts < 5
        AND (locked_until IS NULL OR locked_until < now())
    );
$job$);
COMMIT;
