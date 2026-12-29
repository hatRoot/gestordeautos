-- ============================================================================
-- GESTOERY · Arquitectura RBAC Empresarial (9 Niveles) + Auditoría + RLS
-- Ejecutar en el SQL Editor de Supabase
-- ============================================================================

-- 1. Catálogo de Roles
CREATE TABLE IF NOT EXISTS public.roles (
    id TEXT PRIMARY KEY,
    level INT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.roles (id, level, name, description, permissions) VALUES
('owner', 0, 'Superadministrador (Propietario)', 'Control total del negocio, precios, costos, admins y configuración.', '{"all": true, "manage_admins": true, "view_profits": true, "edit_prices": true, "view_audit": true}'::jsonb),
('admin', 1, 'Administrador General', 'Administra empleados, operaciones, socios y trámites.', '{"manage_employees": true, "manage_partners": true, "view_all_leads": true, "process_orders": true, "view_commissions": true, "redeem_wash": true}'::jsonb),
('supervisor', 2, 'Supervisor', 'Asigna prospectos, supervisa empleados y consulta resultados.', '{"assign_leads": true, "view_all_leads": true}'::jsonb),
('ventas', 3, 'Ejecutivo de Ventas', 'Atiende prospectos asignados, cotiza y da seguimiento.', '{"attend_assigned_leads": true, "view_assigned_phones": true}'::jsonb),
('gestor', 4, 'Gestor de Trámites', 'Procesa trámites y actualiza expedientes asignados.', '{"process_orders": true, "view_assigned_phones": true}'::jsonb),
('contador', 5, 'Contador', 'Consulta ingresos, gastos, comisiones y pagos.', '{"view_commissions": true, "view_finances": true}'::jsonb),
('socio', 6, 'Socio Comercial', 'Consulta únicamente los resultados y comisiones de su establecimiento.', '{"view_own_partner": true, "view_own_commissions": true, "redeem_wash": true}'::jsonb),
('cajero', 7, 'Cajero de Autolavado', 'Valida folios y canjea lavados gratuitos en su sucursal.', '{"redeem_wash": true}'::jsonb),
('cliente', 8, 'Cliente', 'Consulta exclusivamente su trámite y beneficios.', '{"view_own_ticket": true}'::jsonb),
('standard', 9, 'Usuario estándar', 'Acceso base; los permisos de módulos se asignan por separado.', '{"view_dashboard": true}'::jsonb)
ON CONFLICT (id) DO UPDATE SET
    level = EXCLUDED.level,
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    permissions = EXCLUDED.permissions;

-- 2. Ampliar tabla profiles para RBAC
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Actualizar constraint de role si existía solo ('admin', 'partner')
DO $$
BEGIN
    ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
    ALTER TABLE public.profiles
        ADD CONSTRAINT profiles_role_check
        CHECK (role IN ('owner', 'admin', 'standard', 'supervisor', 'ventas', 'gestor', 'contador', 'socio', 'cajero', 'cliente', 'partner'));
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

-- 3. Tabla de Auditoría (Quién hizo qué, cuándo y qué modificó)
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id BIGSERIAL PRIMARY KEY,
    actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    actor_email TEXT,
    action TEXT NOT NULL,
    target_table TEXT,
    target_id TEXT,
    remote_ip TEXT,
    user_agent TEXT,
    details JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Solo owner puede consultar toda la auditoría
DROP POLICY IF EXISTS "audit_logs_owner_read" ON public.audit_logs;
CREATE POLICY "audit_logs_owner_read" ON public.audit_logs
    FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.user_id = auth.uid() AND p.role = 'owner' AND p.status = 'active'
        )
    );

-- Cualquier usuario autenticado activo puede insertar su propio evento de auditoría
DROP POLICY IF EXISTS "audit_logs_insert_auth" ON public.audit_logs;
CREATE POLICY "audit_logs_insert_auth" ON public.audit_logs
    FOR INSERT
    WITH CHECK (auth.uid() = actor_id);

-- 4. Protección del Propietario (Owner) en profiles: ningún admin puede eliminar o degradar al owner
DROP POLICY IF EXISTS "profiles_protect_owner_update" ON public.profiles;
CREATE POLICY "profiles_protect_owner_update" ON public.profiles
    FOR UPDATE
    USING (
        (role <> 'owner')
        OR (user_id = auth.uid())
    );
