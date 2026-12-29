BEGIN;

ALTER TABLE public.audit_logs
    ADD COLUMN IF NOT EXISTS remote_ip TEXT,
    ADD COLUMN IF NOT EXISTS user_agent TEXT;

-- Keep historical actor identity as a snapshot after deleting an account.
DO $$
DECLARE constraint_name TEXT;
BEGIN
    FOR constraint_name IN
        SELECT c.conname
        FROM pg_catalog.pg_constraint c
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'public.audit_logs'::regclass
          AND c.contype = 'f'
          AND a.attname = 'actor_id'
    LOOP
        EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END;
$$;

ALTER TABLE public.audit_logs
    ADD CONSTRAINT audit_logs_actor_id_fkey
    FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;

COMMIT;
