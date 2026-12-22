import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/root-login/index.ts';

async function internalPassword(userId,password,service='server-key') {
    const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(service),
        {name:'HMAC',hash:'SHA-256'},false,['sign']);
    const signature=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(userId+'\0'+password));
    return Array.from(new Uint8Array(signature),byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function run(password='2468',{role='standard',status='active',legacy=false}={}) {
    const calls=[];
    const handle=createHandler(name=>name==='SUPABASE_URL'?'https://test.invalid':name==='SUPABASE_SECRET_KEYS'?'{}':
        name==='SUPABASE_PUBLISHABLE_KEYS'?'{}':name==='SUPABASE_SERVICE_ROLE_KEY'?'server-key':
        name==='SUPABASE_ANON_KEY'?'anon-key':undefined,
    async(url,init)=>{
        const {pathname,search}=new URL(url);
        const body=init.body?JSON.parse(init.body):null;
        calls.push({pathname,search,body});
        if(pathname==='/rest/v1/profiles') return Response.json([{
            user_id:'uid',email:'test-user@accounts.gestor-autos.invalid',role,status
        }]);
        if(pathname==='/auth/v1/token') {
            if(!legacy&&body.password===await internalPassword('uid','2468')||legacy&&body.password==='2468') {
                return Response.json({user:{id:'uid'},access_token:'access',refresh_token:'refresh'});
            }
            return Response.json({msg:'invalid credentials'},{status:400});
        }
        throw new Error('Unexpected request '+pathname);
    });
    const response=await handle(new Request('https://test.invalid/root-login',{
        method:'POST',body:JSON.stringify({action:'username-login',username:'test-user',password})
    }));
    return {calls,response,data:await response.json()};
}

test('Login con usuario usa sesión Auth y el rol del perfil activo',async()=>{
    const {calls,response,data}=await run();
    assert.equal(response.status,200);
    assert.deepEqual(data,{ok:true,access_token:'access',refresh_token:'refresh'});
    assert.equal(calls[0].pathname,'/rest/v1/profiles');
    assert.equal(calls[1].pathname,'/auth/v1/token');
    assert.notEqual(calls[1].body.password,'2468');
});

test('Usuario o contraseña incorrectos se rechazan',async()=>{
    const {response,data}=await run('wrong');
    assert.equal(response.status,401);
    assert.deepEqual(data,{ok:false});
});

test('Usuario suspendido no llega a Auth',async()=>{
    const {calls,response}=await run('2468',{status:'suspended'});
    assert.equal(response.status,401);
    assert.equal(calls.length,1);
});

test('Usuarios anteriores siguen entrando por la contraseña Auth existente',async()=>{
    const {response,data,calls}=await run('2468',{legacy:true});
    assert.equal(response.status,200);
    assert.equal(data.ok,true);
    assert.equal(calls.length,3);
    assert.equal(calls[2].body.password,'2468');
});
