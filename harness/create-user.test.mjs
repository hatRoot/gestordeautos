import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHandler } from '../supabase/functions/create-user/index.ts';

const valid = {username:'test-user',password:'1234',role:'standard',partner_code:''};
async function run({body=valid, role='owner', status='active', reject=false, invalid=false, branch=true,
    authHeader='Authorization'}={}) {
    const calls = [];
    const handle = createHandler(name => name === 'SUPABASE_URL' ? 'https://test.invalid' : 'server-key', async (url, init) => {
        const path = new URL(url).pathname;
        calls.push({path, method:init.method, auth:init.headers.Authorization, body:init.body && JSON.parse(init.body)});
        if (path === '/auth/v1/user') return Response.json({id:'actor'}, {status:invalid ? 401 : 200});
        if (path === '/rest/v1/profiles' && init.method === 'GET') return Response.json([{user_id:'actor',role,status}]);
        if (path === '/rest/v1/partners') return Response.json(branch ? [{id:'branch'}] : []);
        if (path === '/auth/v1/admin/users') return Response.json({id:'new'});
        if (path === '/rest/v1/profiles' && reject) return Response.json(
            typeof reject === 'string' ? {message:reject} : {}, {status:403}
        );
        return Response.json({});
    });
    const response = await handle(new Request('https://test.invalid/create-user',{
        method:'POST', headers:{[authHeader]:'Bearer actor-jwt'}, body:JSON.stringify(body)
    }));
    const result = await response.json();
    assert.equal(result.ok,response.ok);
    return {calls,result};
}

test('JWT inválido, admin, propietario suspendido y entradas inválidas no crean cuentas',async () => {
    for (const args of [{body:{...valid,username:'bad user'}},{invalid:true},{role:'admin'},{status:'suspended'},
        {body:{...valid,role:'cajero',partner_code:'al1'}},
        {body:{...valid,role:'owner',partner_code:''}},{body:{...valid,password:'abc'}},{body:{...valid,password:'a'.repeat(73)}}]) {
        const {calls,result} = await run(args);
        assert.equal(result.ok,false);
        assert.ok(calls.every(call => call.method === 'GET'));
    }
});

test('alta con username y rol, secreto Auth interno y auditoría sin contraseña',async () => {
    const {calls,result} = await run();
    assert.deepEqual(result,{ok:true});
    assert.equal(calls[0].auth,'Bearer actor-jwt');
    assert.equal(calls[2].path,'/auth/v1/admin/users');
    assert.equal(calls[2].auth,'Bearer server-key');
    assert.equal(calls[2].body.email_confirm,true);
    assert.notEqual(calls[2].body.password,valid.password);
    assert.equal(calls[3].path,'/auth/v1/admin/users/new');
    assert.equal(calls[3].method,'PUT');
    assert.notEqual(calls[3].body.password,valid.password);
    assert.equal(calls[4].auth,'Bearer actor-jwt');
    assert.equal(calls[4].body.email,'test-user@accounts.gestor-autos.invalid');
    assert.equal(calls[4].body.role,'standard');
    assert.equal(calls[4].body.partner_id,null);
    assert.equal(calls[5].path,'/rest/v1/audit_logs');
    assert.ok(!JSON.stringify(calls.slice(5)).includes(valid.password));
});

test('acepta el token en el encabezado de respaldo usado por el dashboard',async () => {
    const {calls,result} = await run({authHeader:'x-gestoery-authorization'});
    assert.deepEqual(result,{ok:true});
    assert.equal(calls[0].auth,'Bearer actor-jwt');
});

test('si falla el perfil solo se revierte el identificador recién creado',async () => {
    const {calls,result} = await run({reject:true});
    assert.equal(result.ok,false);
    assert.equal(calls.at(-1).method,'DELETE');
    assert.equal(calls.at(-1).path,'/auth/v1/admin/users/new');
});

test('el límite de seis cuentas devuelve un mensaje claro y revierte Auth',async () => {
    const {calls,result} = await run({reject:'límite de 6 usuarios alcanzado'});
    assert.equal(result.ok,false);
    assert.match(result.message,/máximo de 6 usuarios/);
    assert.equal(calls.at(-1).method,'DELETE');
    assert.equal(calls.at(-1).path,'/auth/v1/admin/users/new');
});

test('la ficha de usuario no expone metadatos internos ni correo sintético',async () => {
    const settings = await readFile(new URL('../dashboard-settings.js',import.meta.url),'utf8');
    const access = await readFile(new URL('../dashboard-access.js',import.meta.url),'utf8');
    const html = await readFile(new URL('../dashboard.html',import.meta.url),'utf8');
    for (const label of ["addAttribute('Correo'", "addAttribute('Rol del sistema'", "addAttribute('Estado'",
        "addAttribute('ID'", "addAttribute('Creado'", "addAttribute('Actualizado'"]) {
        assert.equal(settings.includes(label),false,label);
    }
    assert.equal(settings.includes('admin-user-details'),false);
    assert.equal(settings.includes('user.email'),false);
    assert.equal(settings.includes('userRoleSection'),false);
    assert.match(access,/\.select\('user_id, full_name, role, partner_id, partners\(name,code\)'\)/);
    assert.match(html,/id="userConfirmPassword"/);
    assert.match(settings,/password !== confirmation\.value/);
    assert.ok((html.match(/class="toggle-password"/g) || []).length >= 4);
});
