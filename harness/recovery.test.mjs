import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/recover-password/index.ts';

const email='User@example.org', phone='+525555555555';
const finish={action:'finish',channel:'email',contact:email,code:'123456',password:crypto.randomUUID()};
async function attempt(fields, failure='') {
    const calls=[];
    const handle=createHandler(key=>key==='SUPABASE_URL'?'https://example.invalid':key,async (url,init)=>{
        const {pathname,search}=new URL(url);
        calls.push({pathname,search,body:init.body && JSON.parse(init.body),...init.headers,method:init.method});
        if(pathname.endsWith('/recovery_target')) return Response.json(failure==='missing'?null:'uid');
        if(pathname.endsWith('/verify')) {
            if(failure==='code') return new Response(null,{status:403});
            return Response.json({access_token:'verified',user:{id:failure==='mismatch'?'other':'uid'}});
        }
        if(pathname.endsWith('/profiles')) return Response.json([{
            status:failure==='inactive'?'suspended':'active',role:failure==='root'?'owner':'admin'
        }]);
        return Response.json({});
    });
    const response=await handle(new Request('https://example.invalid',{method:'POST',body:JSON.stringify(fields)}));
    return {calls,result:await response.json()};
}

test('Recuperación valida contactos, códigos y contraseña antes de consultar Auth',async()=>{
    for(const invalid of [{contact:'root'},{channel:'sms',contact:'555'},{channel:'invalid'},
        {code:'abc'},{password:'short'},{password:'á'.repeat(40)}]){
        assert.deepEqual(await attempt({...finish,...invalid}),{calls:[],result:{ok:false}});
    }
});

test('Contacto no elegible recibe respuesta neutra sin envío ni cambio de contraseña',async()=>{
    for(const action of ['start','finish']){
        const {result,calls}=await attempt({...finish,action},'missing');
        assert.deepEqual(result,{ok:action==='start'});
        assert.equal(calls.length,1);
    }
});

for(const channel of ['email','sms','whatsapp']) test('Recuperación por '+channel+' cierra las sesiones y no devuelve tokens',async()=>{
    const contact=channel==='email'?email:phone;
    const identity=channel==='email'?{email:email.toLowerCase()}:{phone};
    const start=await attempt({action:'start',channel,contact});
    assert.deepEqual(start.result,{ok:true});
    assert.equal(start.calls[0].apikey,'SUPABASE_SERVICE_ROLE_KEY');
    assert.deepEqual(start.calls[0].body,{p_contact:contact.toLowerCase(),p_channel:channel,p_action:'start'});
    assert.equal(start.calls[1].pathname,channel==='email'?'/auth/v1/recover':'/auth/v1/otp');
    assert.deepEqual(start.calls[1].body,channel==='email'?identity:{...identity,create_user:false,channel});
    const {calls,result}=await attempt({...finish,channel,contact});
    assert.deepEqual(result,{ok:true});
    assert.deepEqual(calls.map(c=>c.pathname),['/rest/v1/rpc/recovery_target','/auth/v1/verify','/rest/v1/profiles','/auth/v1/user','/auth/v1/logout']);
    assert.deepEqual(calls[1].body,{...identity,type:channel==='email'?'recovery':'sms',token:finish.code});
    for(const c of calls.slice(2)) assert.equal(c.Authorization,'Bearer verified');
    assert.equal(calls[3].method,'PUT');
    assert.deepEqual(calls[3].body,{password:finish.password});
    assert.equal(calls[4].search,'?scope=global');
});

test('Deniega root, perfil suspendido, código inválido y sesión de otra identidad',async()=>{
    for(const failure of ['root','inactive','code','mismatch']){
        const {calls,result}=await attempt(finish,failure);
        assert.deepEqual(result,{ok:false});
        assert.ok(!calls.some(c=>c.method==='PUT'));
    }
});

test('La contraseña recuperada permite iniciar sesión por correo en el cliente simulado',async()=>{
    const {calls,result}=await attempt(finish);
    assert.equal(result.ok,true);
    const updated=calls.find(c=>c.method==='PUT').body.password;
    const auth={signInWithPassword:async credentials=>
        credentials.email===email && credentials.password===updated
            ? {data:{session:{user:{id:'uid'}}}} : {error:'invalid'}};
    const window={supabase:{createClient:()=>({auth})}};
    vm.runInNewContext(readFileSync('supabase-client.js','utf8'),{window});
    assert.equal((await window.gaSupabase.login(email,'previous')).error,'invalid');
    assert.equal((await window.gaSupabase.login(email,finish.password)).data.session.user.id,'uid');
});
