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
        const base=env('SUPABASE_URL'), anon=env('SUPABASE_ANON_KEY'), service=env('SUPABASE_SERVICE_ROLE_KEY');
        const authorization=request.headers.get('authorization') || '';
        if (!base || !anon || !service) return reply(false,503);
        if (!/^Bearer \S+$/i.test(authorization)) return reply(false,401);
        const api=(path:string,key:string,bearer:string,method='GET',body?:object)=>send(base+path,{
            method,redirect:'error',signal:AbortSignal.timeout(10000),
            headers:{apikey:key,Authorization:'Bearer '+bearer,'Content-Type':'application/json'},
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
                typeof password!=='string' || password.trim().length<12 || password.length>64 ||
                new TextEncoder().encode(password).length>72) return reply(false,400);

            const targetResponse=await api('/rest/v1/profiles?select=user_id,role&user_id=eq.'+encodeURIComponent(id),service,service);
            if (!targetResponse.ok) return reply(false,503);
            const [target]=await targetResponse.json();
            if (target?.user_id!==id || target.role==='owner') return reply(false,403);
            const updated=await api('/auth/v1/admin/users/'+encodeURIComponent(id),service,service,'PUT',{password});
            if (!updated.ok) return reply(false,updated.status>=500 ? 503 : 400);

            await api('/rest/v1/audit_logs',anon,authorization.slice(7),'POST',{
                actor_id:actor.id,actor_email:actor.email,action:'reset_password',
                target_table:'profiles',target_id:id,details:{method:'owner_reset'}
            }).catch(()=>{});
            return reply(true);
        } catch {
            return reply(false,503);
        }
    };
}

if (typeof Deno!=='undefined') Deno.serve(createHandler(key=>Deno.env.get(key)));
