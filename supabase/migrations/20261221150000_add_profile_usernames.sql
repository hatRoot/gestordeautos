ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username text;

-- Retained for deployments that already applied this migration. New username
-- accounts use a unique synthetic Auth email as the canonical login identity.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_unique
    ON public.profiles (lower(username))
    WHERE username IS NOT NULL;
