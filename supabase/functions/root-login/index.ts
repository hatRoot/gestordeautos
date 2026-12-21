const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store'
};

// Only decode responses received directly from this project's Auth endpoint.
function claims(token: string) {
    const payload = token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    return JSON.parse(atob(payload));
}

export function createHandler(env: (key:string)=>string|undefined, send=fetch) {
    return async (req:Request) => {
        if (req.method === 'OPTIONS') return new Response(null,{status:204,headers});
        const deny = () => Response.json({ok:false},{status:403,headers});
        function defaultKey(name:string) {
            try {
                const keys = JSON.parse(env(name) || '{}');
                return typeof keys.default === 'string' ? keys.default : undefined;
            } catch { return undefined; }
        }
        const base = env('SUPABASE_URL');
        const service = defaultKey('SUPABASE_SECRET_KEYS') || env('SUPABASE_SERVICE_ROLE_KEY');
        const anon = defaultKey('SUPABASE_PUBLISHABLE_KEYS') || env('SUPABASE_ANON_KEY');
        if (!base || !service || !anon || req.method !== 'POST') return deny();
        async function post(path:string, body:object, key:string) {
            const keyIsOpaque = key.startsWith('sb_secret_') || key.startsWith('sb_publishable_');
            const response = await send(base+path, {
                method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
                headers:{apikey:key,...(keyIsOpaque ? {} : {Authorization:'Bearer '+key}),'Content-Type':'application/json'},
                body:JSON.stringify(body)
            });
            if (!response.ok) {
                console.error('root-login upstream rejected', path, response.status);
                throw new Error('upstream rejected');
            }
            return response.json();
        }
        try {
            const {action,password,code} = await req.json();
            if (!['start','verify','resume'].includes(action) || typeof password !== 'string' ||
                password.length < 4 || new TextEncoder().encode(password).length > 72 ||
                (action === 'verify' && (typeof code !== 'string' || !/^\d{6,10}$/.test(code)))) return deny();
            const path = '/rest/v1/rpc/check_root_login';
            const email = await post(path,{p_password:password},service);
            if (!email || typeof email !== 'string') return deny();
            if (action === 'resume') {
                const authorization = req.headers.get('authorization') || '';
                const bearer = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
                if (!bearer) return deny();
                const current = await send(base + '/auth/v1/user', {
                    method:'GET', redirect:'error', signal:AbortSignal.timeout(10000),
                    headers:{apikey:anon, Authorization:'Bearer '+bearer}
                });
                if (!current.ok) return deny();
                const user = await current.json();
                const active = claims(bearer);
                if (active.role !== 'authenticated' || !active.session_id || active.sub !== user?.id ||
                    user.email?.toLowerCase() !== email) return deny();
                const approved = await post(path,{p_password:password,p_session:active.session_id},service);
                return Response.json({ok:approved === email},{headers});
            }
            if (action === 'start') {
                await post('/auth/v1/otp',{email,create_user:false},anon);
                return Response.json({ok:true},{headers});
            }
            const verified = await post('/auth/v1/verify',{email,token:code,type:'email'},anon);
            const pending = claims(verified.access_token);
            if (pending.role !== 'root_pending' || !pending.session_id || !verified.refresh_token ||
                verified.user?.email?.toLowerCase() !== email || verified.user.id !== pending.sub) return deny();
            const approved = await post(path,{p_password:password,p_session:pending.session_id},service);
            if (approved !== email) return deny();
            const tokens = await post('/auth/v1/token?grant_type=refresh_token',{refresh_token:verified.refresh_token},anon);
            const active = claims(tokens.access_token);
            if (active.role !== 'authenticated' || active.sub !== pending.sub ||
                active.session_id !== pending.session_id || !tokens.refresh_token) return deny();
            return Response.json({ok:true, access_token:tokens.access_token, refresh_token:tokens.refresh_token},{headers});
        } catch (error) {
            if (!(error instanceof Error) || error.message !== 'upstream rejected') {
                console.error('root-login internal failure', error instanceof Error ? error.message : 'unknown');
            }
            return deny();
        }
    };
}
if (typeof Deno !== 'undefined') Deno.serve(createHandler(name=>Deno.env.get(name)));
