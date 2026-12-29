const headers = {
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'no-store'
};

export function createHandler(env:(key:string)=>string|undefined, send=fetch) {
    return async (request:Request) => {
        const reply = (ok:boolean,status=200) => Response.json({ok},{status,headers});
        if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
        if (request.method!=='POST') return reply(false,405);
        const base=env('SUPABASE_URL');
        let anon=env('SUPABASE_ANON_KEY');
        try {
            const keys=JSON.parse(env('SUPABASE_PUBLISHABLE_KEYS')||'{}');
            if (typeof keys.default==='string') anon=keys.default;
        } catch { /* Use the legacy anon key. */ }
        let service=env('SUPABASE_SERVICE_ROLE_KEY');
        try {
            const keys=JSON.parse(env('SUPABASE_SECRET_KEYS')||'{}');
            if (typeof keys.default==='string') service=keys.default;
        } catch { /* Use the legacy service role key. */ }
        const authorization=request.headers.get('authorization') || '';
        if (!base || !anon || !service) return reply(false,503);
        if (!/^Bearer \S+$/i.test(authorization)) return reply(false,401);
        const api=(path:string,key:string,bearer:string,method='GET',body?:object)=>send(base+path,{
            method,redirect:'error',signal:AbortSignal.timeout(10000),
            headers:{apikey:key,...(key.startsWith('sb_secret_')&&bearer===key?{}:{Authorization:'Bearer '+bearer}),'Content-Type':'application/json'},
            body:body ? JSON.stringify(body) : undefined
        });
        try {
            const actorResponse=await api('/auth/v1/user',anon,authorization.slice(7));
            if (!actorResponse.ok) return reply(false,401);
            const actor=await actorResponse.json();
            if (!actor?.id) return reply(false,401);

            const ownerResponse=await api('/rest/v1/profiles?select=user_id,role,status&user_id=eq.'+encodeURIComponent(actor.id),anon,authorization.slice(7));
            if (!ownerResponse.ok) return reply(false,503);
            const [owner]=await ownerResponse.json();
            if (owner?.user_id!==actor.id || owner.role!=='owner' || owner.status!=='active') return reply(false,403);

            const input=await request.json().catch(()=>null);
            const id=typeof input?.user_id==='string' ? input.user_id : '';
            const password=input?.password;
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || id===actor.id ||
                typeof password!=='string' || password.trim().length<4 || password.length>64 ||
                new TextEncoder().encode(password).length>72) return reply(false,400);

            const targetResponse=await api('/rest/v1/profiles?select=user_id,email,role&user_id=eq.'+encodeURIComponent(id),service,service);
            if (!targetResponse.ok) return reply(false,503);
            const [target]=await targetResponse.json();
            if (target?.user_id!==id || target.role==='owner') return reply(false,403);
            // Match create-user/root-login: Supabase stores an internal HMAC so
            // application passwords can remain at the supported four-character minimum.
            const cryptoKey=await crypto.subtle.importKey('raw',new TextEncoder().encode(service),
                {name:'HMAC',hash:'SHA-256'},false,['sign']);
            const signature=await crypto.subtle.sign('HMAC',cryptoKey,
                new TextEncoder().encode(id+'\0'+password));
            const authPassword=Array.from(new Uint8Array(signature),byte=>byte.toString(16).padStart(2,'0')).join('');
            const updated=await api('/auth/v1/admin/users/'+encodeURIComponent(id),service,service,'PUT',
                {password:authPassword});
            if (!updated.ok) return reply(false,updated.status>=500 ? 503 : 400);

            const forwarded=request.headers.get('x-forwarded-for')?.split(',').map(value=>value.trim()).filter(Boolean);
            const audit=await api('/rest/v1/audit_logs',service,service,'POST',{
                actor_id:actor.id,actor_email:actor.email,action:'reset_password',
                target_table:'profiles',target_id:id,remote_ip:request.headers.get('cf-connecting-ip')||forwarded?.at(-1)||null,
                user_agent:request.headers.get('user-agent')||null,
                details:{method:'owner_reset',username:target.email?.split('@')[0]||null}
            }).catch(()=>null);
            return Response.json({ok:true,audit_warning:!audit?.ok},{status:200,headers});
        } catch {
            return reply(false,503);
        }
    };
}

if (typeof Deno!=='undefined') Deno.serve(createHandler(key=>Deno.env.get(key)));
