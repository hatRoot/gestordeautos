const roles = new Set(['admin', 'standard']);
const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-gestoery-authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store'
};

export function createHandler(env: (key: string) => string | undefined, send = fetch) {
    return async (req: Request): Promise<Response> => {
        const fail = (status: number, message: string) => Response.json({ok:false, message}, {status, headers});
        if (req.method === 'OPTIONS') return new Response(null, {status:204, headers});
        if (req.method !== 'POST') return fail(405, 'Usa POST.');
        const auth = req.headers.get('x-gestoery-authorization') || req.headers.get('authorization') || '';
        if (!/^Bearer \S+$/i.test(auth)) return fail(401, 'Inicia sesión.');
        const base = env('SUPABASE_URL');
        let key = env('SUPABASE_SERVICE_ROLE_KEY');
        try {
            const keys = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}');
            if (typeof keys.default === 'string') key = keys.default;
        } catch { /* Use the legacy service role key. */ }
        if (!base || !key) return fail(503, 'Servicio sin configurar.');
        function api(path: string, method = 'GET', body?: unknown, authorization?: string) {
            const opaque = key!.startsWith('sb_secret_');
            const bearer = authorization || (opaque ? undefined : 'Bearer ' + key);
            return send(base + path, {
                method, redirect:'error', signal:AbortSignal.timeout(10000),
                headers:{apikey:key!, ...(bearer ? {Authorization:bearer} : {}), 'Content-Type':'application/json'},
                body:body ? JSON.stringify(body) : undefined
            });
        }
        async function authPassword(userId: string, password: string) {
            const cryptoKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(key!),
                {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
            const signature = await crypto.subtle.sign('HMAC', cryptoKey,
                new TextEncoder().encode(userId + '\0' + password));
            return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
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
            const username = clean(input?.username).toLowerCase();
            const full_name = username;
            // A private synthetic Auth email lets Supabase keep its password
            // authentication while the application exposes username only.
            const email = username + '@accounts.gestor-autos.invalid';
            const password = input?.password;
            const role = input?.role;
            const code = clean(input?.partner_code).toUpperCase();
            if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) || username === 'root' || !roles.has(role) ||
                typeof password !== 'string' || password.length < 4 || new TextEncoder().encode(password).length > 72) {
                return fail(400, 'Revisa el usuario, rol y contraseña (mínimo 4 caracteres).');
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

            // Auth requires at least six characters. Keep the user's 4+ character
            // password out of Auth by mapping it to a server-keyed internal secret.
            const initialPassword = Array.from(crypto.getRandomValues(new Uint8Array(32)),
                byte => byte.toString(16).padStart(2, '0')).join('');
            const created = await api('/auth/v1/admin/users', 'POST', {email,password:initialPassword,email_confirm:true});
            if (!created.ok) {
                if (created.status >= 500) return fail(503, 'Auth no está disponible.');
                return fail(400, 'Revisa si el nombre de usuario ya existe y si la contraseña cumple los requisitos.');
            }
            const {id} = await created.json();
            if (!id) return fail(502, 'Verifica la cuenta en Auth antes de reintentar.');
            let profileFailure = '';
            try {
                const authUpdated = await api('/auth/v1/admin/users/' + encodeURIComponent(id), 'PUT', {
                    password: await authPassword(id, password), email_confirm: true
                });
                if (!authUpdated.ok) throw new Error();
                // Use the owner's JWT so profile RLS rechecks authorization at insertion.
                const saved = await api('/rest/v1/profiles', 'POST', {
                    // Auth's unique synthetic email is the canonical username;
                    // keep profiles compatible with projects before migration rollout.
                    user_id:id, email, full_name, role, status:'active', partner_id, created_by:actor.id
                }, auth);
                if (!saved.ok) {
                    const details = await saved.json().catch(() => null);
                    profileFailure = String(details?.message || '');
                    throw new Error();
                }
            } catch {
                const removed = await api('/auth/v1/admin/users/' + encodeURIComponent(id), 'DELETE').catch(() => null);
                if (!removed?.ok) return fail(500, 'Alta incompleta. Revisa la cuenta en Auth antes de reintentar.');
                if (profileFailure.includes('límite de 6 usuarios')) {
                    return fail(409, 'Se alcanzó el máximo de 6 usuarios, incluido root.');
                }
                return fail(500, 'No se pudo guardar el perfil. Se revirtió el alta.');
            }
            try {
                const forwarded = req.headers.get('x-forwarded-for')?.split(',').map(value => value.trim()).filter(Boolean);
                const audit = await api('/rest/v1/audit_logs', 'POST', {
                    actor_id:actor.id, actor_email:actor.email, action:'create_user',
                    target_table:'profiles', target_id:id,
                    remote_ip:req.headers.get('cf-connecting-ip') || forwarded?.at(-1) || null,
                    user_agent:req.headers.get('user-agent') || null,
                    details:{username,role,partner_id}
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
