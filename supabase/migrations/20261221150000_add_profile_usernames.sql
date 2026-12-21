ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username text;

-- Existing accounts keep their current login. New username-only accounts
-- receive a unique, case-insensitive application username.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_unique
    ON public.profiles (lower(username))
    WHERE username IS NOT NULL;
