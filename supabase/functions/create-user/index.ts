const roles = new Set(['admin', 'supervisor', 'ventas', 'gestor', 'contador', 'socio', 'cajero', 'cliente']);
const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store'
};

export function createHandler(env: (key: string) => string | undefined, send = fetch) {
    return async (req: Request): Promise<Response> => {
        const fail = (status: number, message: string) => Response.json({ok:false, message}, {status, headers});
        if (req.method === 'OPTIONS') return new Response(null, {status:204, headers});
        if (req.method !== 'POST') return fail(405, 'Usa POST.');
        const auth = req.headers.get('authorization') || '';
        if (!/^Bearer \S+$/i.test(auth)) return fail(401, 'Inicia sesión.');
        const base = env('SUPABASE_URL');
        const key = env('SUPABASE_SERVICE_ROLE_KEY');
        if (!base || !key) return fail(503, 'Servicio sin configurar.');
        function api(path: string, method = 'GET', body?: unknown, authorization = 'Bearer ' + key) {
            return send(base + path, {
                method, redirect:'error', signal:AbortSignal.timeout(10000),
                headers:{apikey:key!, Authorization:authorization, 'Content-Type':'application/json'},
                body:body ? JSON.stringify(body) : undefined
            });
        }
        try {
            const user = await api('/auth/v1/user', 'GET', undefined, auth);
            if (!user.ok) return fail(401, 'Vuelve a iniciar sesión.');
            const actor = await user.json();
            if (!actor?.id) return fail(401, 'Sesión inválida.');
            const owner = await api('/rest/v1/profiles?select=user_id,role,status&user_id=eq.' + encodeURIComponent(actor.id), 'GET', undefined, auth);
            if (!owner.ok) return fail(503, 'No se pudo consultar el perfil.');
            const [profile] = await owner.json();
            if (profile?.user_id !== actor.id || profile.role !== 'owner' || profile.status !== 'active') {
                return fail(403, 'Solo el propietario activo puede crear cuentas.');
            }
            const input = await req.json().catch(() => null);
            const clean = (v: unknown) => typeof v === 'string' ? v.trim() : '';
            const full_name = clean(input?.full_name);
            const email = clean(input?.email).toLowerCase();
            const phone = clean(input?.phone);
            if (input?.contacts_verified !== true || !/^\+[1-9]\d{7,14}$/.test(phone)) {
                return fail(400, 'Verifica el correo y el teléfono con indicativo de país.');
            }
            const password = input?.password;
            const role = input?.role;
            const code = clean(input?.partner_code).toUpperCase();
            if (full_name.toLowerCase() === "root" || !roles.has(role) || full_name.length < 2 || full_name.length > 100 ||
                /[\x00-\x1f\x7f]/.test(full_name) || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
                typeof password !== 'string' || password.trim().length < 12 || password.length > 64 || new TextEncoder().encode(password).length > 72) {
                return fail(400, 'Revisa nombre, correo, rol y contraseña de 12 a 64 caracteres.');
            }
            let partner_id = null;
            if (['socio','cajero'].includes(role)) {
                if (!/^[A-Z0-9_-]{1,64}$/.test(code)) return fail(400, 'Indica el código de sucursal.');
                const result = await api('/rest/v1/partners?select=id&active=eq.true&code=eq.' + encodeURIComponent(code));
                if (!result.ok) return fail(503, 'No se pudo consultar la sucursal.');
                const [partner] = await result.json();
                if (!partner?.id) return fail(400, 'Sucursal inexistente o inactiva.');
                partner_id = partner.id;
            } else if (code) return fail(400, 'La sucursal solo aplica a socios y cajeros.');

            // Admin API creates a confirmed account without inviting it or replacing the caller session.
            const created = await api('/auth/v1/admin/users', 'POST', {email,phone,password,email_confirm:true,phone_confirm:true});
            if (!created.ok) {
                if (created.status >= 500) return fail(503, 'Auth no está disponible.');
                return fail(400, 'Revisa si el correo ya existe y si la contraseña cumple los requisitos.');
            }
            const {id} = await created.json();
            if (!id) return fail(502, 'Verifica la cuenta en Auth antes de reintentar.');
            try {
                // Use the owner's JWT so profile RLS rechecks authorization at insertion.
                const saved = await api('/rest/v1/profiles', 'POST', {
                    user_id:id, email, full_name, role, status:'active', partner_id, created_by:actor.id
                }, auth);
                if (!saved.ok) throw new Error();
            } catch {
                const removed = await api('/auth/v1/admin/users/' + encodeURIComponent(id), 'DELETE').catch(() => null);
                if (!removed?.ok) return fail(500, 'Alta incompleta. Revisa la cuenta en Auth antes de reintentar.');
                return fail(500, 'No se pudo guardar el perfil. Se revirtió el alta.');
            }
            try {
                const audit = await api('/rest/v1/audit_logs', 'POST', {
                    actor_id:actor.id, actor_email:actor.email, action:'create_user',
                    target_table:'profiles', target_id:id, details:{role,partner_id}
                }, auth);
                if (!audit.ok) throw new Error();
            } catch {
                console.warn('No se pudo auditar el alta de usuario.');
            }
            return Response.json({ok:true}, {headers});
        } catch {
            return fail(503, 'Servicio no disponible. Verifica el alta antes de reintentar.');
        }
    };
}

if (typeof Deno !== 'undefined') Deno.serve(createHandler(name => Deno.env.get(name)));
