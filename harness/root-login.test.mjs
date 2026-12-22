import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/root-login/index.ts';

const token = role => 'mock.'+btoa(JSON.stringify({role,session_id:'test',sub:'user'}))+'.mock';
async function attempt(password,valid=true) {
    const calls=[];
    const handle=createHandler(key=>key==='SUPABASE_URL'?'https://test.invalid':key,async (url,init)=>{
        const {pathname}=new URL(url);
        const body=init.body?JSON.parse(init.body):null;
        calls.push({pathname,body});
        if(pathname.endsWith('/check_root_login')) return Response.json(valid?'root@example.org':null);
        if(pathname.includes('/profiles?')) return Response.json([{user_id:'user',email:'root@example.org',role:'owner',status:'active'}]);
        if(pathname.includes('/admin/users/')) {
            assert.equal(init.method,'PUT');
            assert.equal(typeof body.password,'string');
            assert.ok(body.password.length>=12);
            assert.equal(body.email_confirm,true);
            return Response.json({});
        }
        if(pathname.includes('grant_type=password')) return Response.json({
            user:{id:'user'},access_token:token('root_pending'),refresh_token:'one'
        });
        if(pathname.includes('grant_type=refresh_token')) return Response.json({
            access_token:token('authenticated'),refresh_token:'two'
        });
        throw new Error('Unexpected request '+pathname);
    });
    const response=await handle(new Request('https://example.org',{method:'POST',
        body:JSON.stringify({action:'password-login',password})}));
    return {calls,data:await response.json(),status:response.status};
}

test('Root inicia con contraseña de cuatro caracteres sin pedir código de correo',async()=>{
    const {data,status,calls}=await attempt('1455');
    assert.equal(status,200);
    assert.equal(data.ok,true);
    assert.equal(data.refresh_token,'two');
    assert.ok(calls.some(call=>call.pathname.includes('grant_type=password')));
    assert.ok(!calls.some(call=>call.pathname.includes('/otp')||call.pathname.includes('/verify')));
});

test('Contraseña incorrecta se rechaza antes de iniciar sesión',async()=>{
    const {data,status,calls}=await attempt('1455',false);
    assert.equal(status,401);
    assert.deepEqual(data,{ok:false});
    assert.equal(calls.length,1);
});

test('Rechaza una contraseña menor a cuatro caracteres',async()=>{
    const {data,calls}=await attempt('123');
    assert.deepEqual(data,{ok:false});
    assert.equal(calls.length,0);
});
