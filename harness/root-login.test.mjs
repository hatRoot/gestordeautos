import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/root-login/index.ts';

const token = role => 'mock.'+btoa(JSON.stringify({role,session_id:'test',sub:'user'}))+'.mock';
async function attempt(action, failure='', password=crypto.randomUUID()) {
    const calls=[], email='test@example.org';
    const handle=createHandler(key=>key==='SUPABASE_URL'?'https://test.invalid':key,async (url,init)=>{
        const {pathname}=new URL(url);
        calls.push(pathname);
        const body=JSON.parse(init.body);
        if(pathname.endsWith('/check_root_login')) {
            assert.equal(init.headers.apikey,'SUPABASE_SERVICE_ROLE_KEY');
            return Response.json(failure==='password'||(body.p_session&&failure==='approval')?null:email);
        }
        assert.equal(init.headers.apikey,'SUPABASE_ANON_KEY');
        if(pathname.endsWith('/otp')) {
            assert.deepEqual(body,{email,create_user:false});
            return Response.json({});
        }
        if(pathname.endsWith('/verify')) {
            if(failure==='code') return new Response(null,{status:403});
            return Response.json({user:{email,id:'user'},access_token:token(failure==='hook'?'authenticated':'root_pending'),refresh_token:'one'});
        }
        return Response.json({access_token:token('authenticated'),refresh_token:'two'});
    });
    const response=await handle(new Request('https://example.org',{method:'POST',
        body:JSON.stringify({action,password,code:'123456'})}));
    return {calls,data:await response.json()};
}
test('Solo una contraseña válida inicia el correo',async()=>{
    assert.equal((await attempt('start','password')).calls.length,1);
    assert.equal((await attempt('start')).data.ok,true);
    assert.equal((await attempt('start','', '2468')).data.ok,true);
    assert.deepEqual((await attempt('start','', '123')).data,{ok:false});
});
test('No devuelve tokens sin código, hook y aprobación de la sesión',async()=>{
    for(const failure of ['password','code','hook','approval']) {
        assert.deepEqual((await attempt('verify',failure)).data,{ok:false});
    }
    assert.equal((await attempt('verify')).data.refresh_token,'two');
});
