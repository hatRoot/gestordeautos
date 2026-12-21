import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../supabase/functions/create-user/index.ts';

const valid = {phone:'+525500000001',contacts_verified:true,full_name:'Test User', email:'test@example.org', password:'test-pass-123', role:'standard', partner_code:''};
async function run({body=valid, role='owner', status='active', reject=false, invalid=false, branch=true}={}) {
    const calls = [];
    const handle = createHandler(name => name === 'SUPABASE_URL' ? 'https://test.invalid' : 'server-key', async (url, init) => {
        const path = new URL(url).pathname;
        calls.push({path, method:init.method, auth:init.headers.Authorization, body:init.body && JSON.parse(init.body)});
        if (path === '/auth/v1/user') return Response.json({id:'actor'}, {status:invalid ? 401 : 200});
        if (path === '/rest/v1/profiles' && init.method === 'GET') return Response.json([{user_id:'actor',role,status}]);
        if (path === '/rest/v1/partners') return Response.json(branch ? [{id:'branch'}] : []);
        if (path === '/auth/v1/admin/users') return Response.json({id:'new'});
        if (path === '/rest/v1/profiles' && reject) return Response.json({}, {status:403});
        return Response.json({});
    });
    const response = await handle(new Request('https://test.invalid/create-user',{
        method:'POST', headers:{Authorization:'Bearer actor-jwt'}, body:JSON.stringify(body)
    }));
    const result = await response.json();
    assert.equal(result.ok,response.ok);
    return {calls,result};
}

test('JWT inválido, admin, propietario suspendido y entradas inválidas no crean cuentas',async () => {
    for (const args of [{body:{...valid,phone:''}},{body:{...valid,contacts_verified:false}},{invalid:true},{role:'admin'},{status:'suspended'},
        {body:{...valid,role:'cajero',partner_code:'al1'}},
        {body:{...valid,role:'owner',partner_code:''}},{body:{...valid,password:'a'.repeat(11)}},{body:{...valid,password:'a'.repeat(65)}}]) {
        const {calls,result} = await run(args);
        assert.equal(result.ok,false);
        assert.ok(calls.every(call => call.method === 'GET'));
    }
});

test('alta sin invitación, perfil con JWT original y auditoría sin contraseña',async () => {
    const {calls,result} = await run();
    assert.deepEqual(result,{ok:true});
    assert.equal(calls[0].auth,'Bearer actor-jwt');
    assert.equal(calls[2].path,'/auth/v1/admin/users');
    assert.equal(calls[2].auth,'Bearer server-key');
    assert.equal(calls[2].body.email_confirm,true);
    assert.equal(calls[2].body.phone,valid.phone);
    assert.equal(calls[2].body.phone_confirm,true);
    assert.equal(calls[3].auth,'Bearer actor-jwt');
    assert.equal(calls[3].body.partner_id,null);
    assert.equal(calls[4].path,'/rest/v1/audit_logs');
    assert.ok(!JSON.stringify(calls.slice(4)).includes(valid.password));
});

test('si falla el perfil solo se revierte el identificador recién creado',async () => {
    const {calls,result} = await run({reject:true});
    assert.equal(result.ok,false);
    assert.equal(calls.at(-1).method,'DELETE');
    assert.equal(calls.at(-1).path,'/auth/v1/admin/users/new');
});
