-- Habilita el rol estándar canónico y permite que perfiles activos no owner
-- puedan autenticar en el dashboard. Los permisos de datos siguen en RLS/RPC.
BEGIN;

INSERT INTO public.roles (id, level, name, description, permissions)
VALUES ('standard', 9, 'Usuario estándar', 'Acceso base al panel; permisos específicos se otorgan mediante roles/RLS.', '{"view_dashboard": true}'::jsonb)
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    permissions = EXCLUDED.permissions;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check
    CHECK (role IN ('owner', 'admin', 'standard', 'supervisor', 'ventas', 'gestor', 'contador', 'socio', 'cajero', 'cliente', 'partner'));

COMMIT;
