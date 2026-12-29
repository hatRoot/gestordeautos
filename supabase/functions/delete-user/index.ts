const headers = {
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'no-store'
};

export function createHandler(env:(key:string)=>string|undefined, send=fetch) {
    return async (request:Request) => {
        const reply=(ok:boolean,status=200)=>Response.json({ok},{status,headers});
        if(request.method==='OPTIONS') return new Response(null,{status:204,headers});
        if(request.method!=='POST') return reply(false,405);
        const base=env('SUPABASE_URL');
        let anon=env('SUPABASE_ANON_KEY'), service=env('SUPABASE_SERVICE_ROLE_KEY');
        try {
            const keys=JSON.parse(env('SUPABASE_PUBLISHABLE_KEYS')||'{}');
            if(typeof keys.default==='string') anon=keys.default;
        } catch { /* Use the legacy anon key. */ }
        try {
            const keys=JSON.parse(env('SUPABASE_SECRET_KEYS')||'{}');
            if(typeof keys.default==='string') service=keys.default;
        } catch { /* Use the legacy service role key. */ }
        const authorization=request.headers.get('authorization')||'';
        if(!base||!anon||!service) return reply(false,503);
        if(!/^Bearer \S+$/i.test(authorization)) return reply(false,401);
        const userToken=authorization.slice(7);
        const api=(path:string,key:string,bearer:string,method='GET',body?:object,prefer?:string)=>send(base+path,{
            method,redirect:'error',signal:AbortSignal.timeout(10000),
            headers:{apikey:key,...(key.startsWith('sb_secret_')&&bearer===key?{}:{Authorization:'Bearer '+bearer}),
                'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},
            body:body?JSON.stringify(body):undefined
        });
        try {
            const actorResponse=await api('/auth/v1/user',anon,userToken);
            if(!actorResponse.ok) return reply(false,401);
            const actor=await actorResponse.json();
            if(!actor?.id) return reply(false,401);
            const ownerResponse=await api('/rest/v1/profiles?select=user_id,role,status&user_id=eq.'+
                encodeURIComponent(actor.id),anon,userToken);
            if(!ownerResponse.ok) return reply(false,503);
            const [owner]=await ownerResponse.json();
            if(owner?.user_id!==actor.id||owner.role!=='owner'||owner.status!=='active') return reply(false,403);

            const input=await request.json().catch(()=>null);
            const id=typeof input?.user_id==='string'?input.user_id:'';
            if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)||id===actor.id) return reply(false,400);
            const targetResponse=await api('/rest/v1/profiles?select=user_id,email,full_name,role&user_id=eq.'+
                encodeURIComponent(id),service,service);
            if(!targetResponse.ok) return reply(false,503);
            const [target]=await targetResponse.json();
            if(target?.user_id!==id) return reply(false,404);
            if(target.role==='owner') return reply(false,403);

            const forwarded=request.headers.get('x-forwarded-for')?.split(',').map(value=>value.trim()).filter(Boolean);
            const metadata={username:target.email?.split('@')[0]||target.full_name||null,role:target.role,
                remote_ip:request.headers.get('cf-connecting-ip')||forwarded?.at(-1)||null,
                user_agent:request.headers.get('user-agent')||null};
            const started=await api('/rest/v1/audit_logs',service,service,'POST',{
                actor_id:actor.id,actor_email:actor.email,action:'delete_user_requested',
                target_table:'profiles',target_id:id,remote_ip:metadata.remote_ip,user_agent:metadata.user_agent,
                details:{username:metadata.username,role:metadata.role,outcome:'requested'}
            },'return=minimal');
            if(!started.ok) return reply(false,503);

            const deleted=await api('/auth/v1/admin/users/'+encodeURIComponent(id),service,service,'DELETE');
            if(!deleted.ok) {
                await api('/rest/v1/audit_logs',service,service,'POST',{
                    actor_id:actor.id,actor_email:actor.email,action:'delete_user_failed',
                    target_table:'profiles',target_id:id,remote_ip:metadata.remote_ip,user_agent:metadata.user_agent,
                    details:{username:metadata.username,role:metadata.role,outcome:'failed',status:deleted.status}
                }).catch(()=>null);
                return reply(false,deleted.status>=500?503:400);
            }
            const audit=await api('/rest/v1/audit_logs',service,service,'POST',{
                actor_id:actor.id,actor_email:actor.email,action:'delete_user',
                target_table:'profiles',target_id:id,remote_ip:metadata.remote_ip,user_agent:metadata.user_agent,
                details:{username:metadata.username,role:metadata.role,outcome:'deleted'}
            },'return=minimal');
            return Response.json({ok:true,audit_warning:!audit.ok},{status:200,headers});
        } catch {
            return reply(false,503);
        }
    };
}

if(typeof Deno!=='undefined') Deno.serve(createHandler(name=>Deno.env.get(name)));
