const headers = {
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'no-store'
};

export function createHandler(env:(name:string)=>string|undefined, send=fetch) {
    return async (request:Request) => {
        const reply = (ok:boolean) => Response.json({ok},{headers});
        if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
        if (request.method!=='POST') return reply(false);
        const base=env('SUPABASE_URL'), service=env('SUPABASE_SERVICE_ROLE_KEY'), anon=env('SUPABASE_ANON_KEY');
        if (!base || !service || !anon) return reply(false);
        async function api(path:string, payload:object, key:string, bearer=key, method='POST') {
            const res=await send(base+path,{
                method, headers:{apikey:key, Authorization:'Bearer '+bearer, 'Content-Type':'application/json'},
                redirect:'error', signal:AbortSignal.timeout(10000), body:JSON.stringify(payload)
            });
            if (!res.ok) throw new Error();
            return res;
        }
        let starting=false;
        try {
            const {action,channel,contact,code,password}=await request.json();
            const email=channel==='email';
            if (!['email','whatsapp','sms'].includes(channel) || !['start','finish'].includes(action)
                || typeof contact!=='string' || contact.length>254 ||
                !(email ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/ : /^\+[1-9]\d{7,14}$/).test(contact)) return reply(false);
            starting=action==='start';
            if (!starting && (typeof code!=='string' || !/^\d{6,10}$/.test(code) ||
                typeof password!=='string' || password.trim().length<12 || password.length>64 ||
                new TextEncoder().encode(password).length>72)) return reply(false);
            const identity=email ? {email:contact.toLowerCase()} : {phone:contact};
            const uid=await (await api('/rest/v1/rpc/recovery_target',{
                p_contact:contact.toLowerCase(), p_channel:channel, p_action:action
            },service)).json();
            if (!uid) return reply(starting);
            if (starting) {
                if (email) await api('/auth/v1/recover',identity,anon);
                else await api('/auth/v1/otp',{...identity,create_user:false,channel},anon);
                return reply(true);
            }
            const session=await (await api('/auth/v1/verify',{
                ...identity, type:email?'recovery':'sms',token:code
            },anon)).json();
            if (!session.access_token || session.user?.id!==uid) return reply(false);
            // Use the verified user's own token, never an admin password override.
            const jwt=session.access_token;
            try {
                const profile=await send(base+'/rest/v1/profiles?select=role,status&user_id=eq.'+encodeURIComponent(uid),{
                    headers:{apikey:anon,Authorization:'Bearer '+jwt},redirect:'error',signal:AbortSignal.timeout(10000)
                });
                if (!profile.ok) return reply(false);
                const [row]=await profile.json();
                if (!row?.role || row.role==='owner' || row.status!=='active') return reply(false);
                await api('/auth/v1/user',{password},anon,jwt,'PUT');
                return reply(true);
            } finally {
                await api('/auth/v1/logout?scope=global',{},anon,jwt).catch(()=>{});
            }
        } catch {
            // A start request must not disclose whether a contact is registered.
            return reply(starting);
        }
    };
}
if (typeof Deno!=='undefined') Deno.serve(createHandler(name=>Deno.env.get(name)));
