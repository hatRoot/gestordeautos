const headers = {
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Cache-Control':'no-store'
};

function claims(token:string) {
    const payload=token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    return JSON.parse(atob(payload));
}

export function createHandler(env:(key:string)=>string|undefined,send=fetch) {
    return async (req:Request) => {
        if (req.method==='OPTIONS') return new Response(null,{status:204,headers});
        const deny=(status=403)=>Response.json({ok:false},{status,headers});
        function defaultKey(name:string) {
            try {
                const keys=JSON.parse(env(name)||'{}');
                return typeof keys.default==='string'?keys.default:undefined;
            } catch { return undefined; }
        }
        const base=env('SUPABASE_URL');
        const service=defaultKey('SUPABASE_SECRET_KEYS')||env('SUPABASE_SERVICE_ROLE_KEY');
        const anon=defaultKey('SUPABASE_PUBLISHABLE_KEYS')||env('SUPABASE_ANON_KEY');
        if (!base||!service||!anon||req.method!=='POST') return deny();
        function keyHeaders(key:string) {
            const opaque=key.startsWith('sb_secret_')||key.startsWith('sb_publishable_');
            return {apikey:key,...(opaque?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json'};
        }
        async function request(path:string,method:string,key:string,body?:object) {
            const response=await send(base+path,{
                method,redirect:'error',signal:AbortSignal.timeout(10000),
                headers:keyHeaders(key),body:body?JSON.stringify(body):undefined
            });
            if (!response.ok) {
                console.error('root-login upstream rejected',path,response.status);
                throw new Error('upstream rejected');
            }
            return response.json();
        }
        try {
            const {action,username,password}=await req.json();
            if (action==='username-login') {
                const name=typeof username==='string'?username.trim().toLowerCase():'';
                if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(name)||typeof password!=='string'||
                    password.length<4||new TextEncoder().encode(password).length>72) return deny(401);
                const email=name+'@accounts.gestor-autos.invalid';
                const query='/rest/v1/profiles?select=user_id,email,role,status&email=eq.'+encodeURIComponent(email);
                const rows=await request(query,'GET',service);
                const profile=Array.isArray(rows)?rows[0]:null;
                if (!profile?.user_id||profile.status!=='active'||!['admin','standard'].includes(profile.role)) return deny(401);
                const cryptoKey=await crypto.subtle.importKey('raw',new TextEncoder().encode(service),
                    {name:'HMAC',hash:'SHA-256'},false,['sign']);
                const signature=await crypto.subtle.sign('HMAC',cryptoKey,
                    new TextEncoder().encode(profile.user_id+'\0'+password));
                const authPassword=Array.from(new Uint8Array(signature),byte=>byte.toString(16).padStart(2,'0')).join('');
                let tokens;
                try {
                    tokens=await request('/auth/v1/token?grant_type=password','POST',anon,{email,password:authPassword});
                } catch {
                    // Existing users keep working with their old Auth password.
                    try { tokens=await request('/auth/v1/token?grant_type=password','POST',anon,{email,password}); }
                    catch { return deny(401); }
                }
                if (tokens.user?.id!==profile.user_id||!tokens.access_token||!tokens.refresh_token) return deny(401);
                return Response.json({ok:true,access_token:tokens.access_token,refresh_token:tokens.refresh_token},{headers});
            }
            if (action!=='password-login'||typeof password!=='string'||password.length<4||
                new TextEncoder().encode(password).length>72) return deny();

            const rpc='/rest/v1/rpc/check_root_login';
            const email=await request(rpc,'POST',service,{p_password:password});
            if (typeof email!=='string'||!email) return deny(401);

            const query='/rest/v1/profiles?select=user_id,email,role,status&email=eq.'+
                encodeURIComponent(email)+'&role=eq.owner&status=eq.active';
            const profileRows=await request(query,'GET',service);
            const profile=Array.isArray(profileRows)?profileRows[0]:null;
            if (!profile?.user_id||profile.email?.toLowerCase()!==email.toLowerCase()) return deny();

            // Auth can enforce a stricter password policy than the root account.
            // Use an internal random password for the short-lived sign-in step;
            // the user's root password was already verified by check_root_login.
            const authPassword=Array.from(crypto.getRandomValues(new Uint8Array(32)),
                byte=>byte.toString(16).padStart(2,'0')).join('');
            await request('/auth/v1/admin/users/'+encodeURIComponent(profile.user_id),'PUT',service,
                {password:authPassword,email_confirm:true});
            const tokens=await request('/auth/v1/token?grant_type=password','POST',anon,{email,password:authPassword});
            if (!tokens.access_token||!tokens.refresh_token||tokens.user?.id!==profile.user_id) return deny();
            const pending=claims(tokens.access_token);
            if (pending.role!=='root_pending'||pending.sub!==profile.user_id||!pending.session_id) return deny();

            const approved=await request(rpc,'POST',service,{p_password:password,p_session:pending.session_id});
            if (approved!==email) return deny();
            const refreshed=await request('/auth/v1/token?grant_type=refresh_token','POST',anon,
                {refresh_token:tokens.refresh_token});
            const active=claims(refreshed.access_token);
            if (active.role!=='authenticated'||active.sub!==profile.user_id||
                active.session_id!==pending.session_id||!refreshed.refresh_token) return deny();
            return Response.json({ok:true,access_token:refreshed.access_token,
                refresh_token:refreshed.refresh_token},{headers});
        } catch (error) {
            if (error instanceof Error&&error.message==='upstream rejected') {
                return Response.json({ok:false},{status:503,headers});
            }
            if (!(error instanceof Error)||error.message!=='upstream rejected') {
                console.error('root-login internal failure',error instanceof Error?error.message:'unknown');
            }
            return Response.json({ok:false},{status:503,headers});
        }
    };
}
if (typeof Deno!=='undefined') Deno.serve(createHandler(name=>Deno.env.get(name)));
