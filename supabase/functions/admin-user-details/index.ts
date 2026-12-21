const headers = {
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'no-store'
};

export function createHandler(env:(key:string)=>string|undefined, send=fetch) {
    return async (request:Request) => {
        const reply=(body:object,status=200)=>Response.json(body,{status,headers});
        if(request.method==='OPTIONS') return new Response(null,{status:204,headers});
        if(request.method!=='POST') return reply({ok:false},405);
        const base=env('SUPABASE_URL'),anon=env('SUPABASE_ANON_KEY'),service=env('SUPABASE_SERVICE_ROLE_KEY');
        const authorization=request.headers.get('authorization') || '';
        if(!base || !anon || !service) return reply({ok:false},503);
        if(!/^Bearer \S+$/i.test(authorization)) return reply({ok:false},401);
        const bearer=authorization.slice(7);
        const api=(path:string,key:string,token:string)=>send(base+path,{
            method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),
            headers:{apikey:key,Authorization:'Bearer '+token}
        });
        try {
            const actorResponse=await api('/auth/v1/user',anon,bearer);
            if(!actorResponse.ok) return reply({ok:false},401);
            const actor=await actorResponse.json();
            if(!actor?.id) return reply({ok:false},401);
            const ownerResponse=await api('/rest/v1/profiles?select=user_id,role,status&user_id=eq.'+encodeURIComponent(actor.id),anon,bearer);
            if(!ownerResponse.ok) return reply({ok:false},503);
            const [owner]=await ownerResponse.json();
            if(owner?.user_id!==actor.id || owner.role!=='owner' || owner.status!=='active') return reply({ok:false},403);

            const input=await request.json().catch(()=>null);
            const id=typeof input?.user_id==='string' ? input.user_id : '';
            if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return reply({ok:false},400);
            const profileResponse=await api('/rest/v1/profiles?select=*&user_id=eq.'+encodeURIComponent(id),service,service);
            if(!profileResponse.ok) return reply({ok:false},503);
            const [profile]=await profileResponse.json();
            if(profile?.user_id!==id) return reply({ok:false},404);
            const authResponse=await api('/auth/v1/admin/users/'+encodeURIComponent(id),service,service);
            if(!authResponse.ok) return reply({ok:false},503);
            const accountData=await authResponse.json();
            const account=accountData.user || accountData;
            return reply({ok:true,user:{
                ...profile,
                phone:account.phone || '',
                email_confirmed_at:account.email_confirmed_at || null,
                phone_confirmed_at:account.phone_confirmed_at || null,
                auth_created_at:account.created_at || null,
                last_sign_in_at:account.last_sign_in_at || null
            }});
        } catch {
            return reply({ok:false},503);
        }
    };
}

if(typeof Deno!=='undefined') Deno.serve(createHandler(key=>Deno.env.get(key)));
