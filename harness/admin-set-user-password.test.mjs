import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createHandler} from '../supabase/functions/admin-set-user-password/index.ts';

const actor='11111111-1111-4111-8111-111111111111';
const target='22222222-2222-4222-8222-222222222222';
const password='cambio_seguro_2026';

async function attempt({actorRole='owner',targetRole='admin',authorization=true,body={user_id:target,password}}={}) {
    const calls=[];
    const handle=createHandler(key=>({SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service'})[key],async (url,init)=>{
        const parsed=new URL(url);
        const path=parsed.pathname+parsed.search;
        calls.push({path,method:init.method,body:init.body && JSON.parse(init.body),key:init.headers.apikey});
        if(path==='/auth/v1/user') return Response.json({id:actor,email:'owner@example.org'});
        if(path.endsWith('/profiles?select=user_id,role,status&user_id=eq.'+actor)) {
            return Response.json([{user_id:actor,role:actorRole,status:'active'}]);
        }
        if(path.endsWith('/profiles?select=user_id,email,role&user_id=eq.'+target)) {
            return Response.json([{user_id:target,email:'autolavado@accounts.gestor-autos.invalid',role:targetRole}]);
        }
        return Response.json({id:target});
    });
    const headers=authorization ? {authorization:'Bearer jwt'} : {};
    const response=await handle(new Request('https://example.invalid',{method:'POST',headers,body:JSON.stringify(body)}));
    return {calls,status:response.status,result:await response.json()};
}

test('Solo el propietario activo puede cambiar la contraseña de otro perfil',async()=>{
    const result=await attempt({actorRole:'admin'});
    assert.equal(result.status,403);
    assert.ok(!result.calls.some(call=>call.path.includes('/auth/v1/admin/users/')));
});

test('Rechaza root y contraseñas inválidas',async()=>{
    for (const input of [
        {targetRole:'owner'},
        {body:{user_id:target,password:'abc'}},
        {body:{user_id:target,password:'á'.repeat(40)}},
        {body:{user_id:actor,password}}
    ]) {
        const result=await attempt(input);
        assert.notEqual(result.status,200);
        assert.ok(!result.calls.some(call=>call.path.includes('/auth/v1/admin/users/')));
    }
});

test('Actualiza la contraseña por Admin API sin exponerla en respuesta o auditoría',async()=>{
    const shortPassword='1234';
    const result=await attempt({body:{user_id:target,password:shortPassword}});
    assert.deepEqual(result.result,{ok:true,audit_warning:false});
    const update=result.calls.find(call=>call.path==='/auth/v1/admin/users/'+target);
    assert.equal(update.key,'service');
    const expected=createHmac('sha256','service').update(target+'\0'+shortPassword).digest('hex');
    assert.deepEqual(update.body,{password:expected});
    const audit=result.calls.find(call=>call.path==='/rest/v1/audit_logs');
    assert.equal(audit.body.target_id,target);
    assert.equal(audit.body.details.username,'autolavado');
    assert.ok(!JSON.stringify(audit.body).includes(shortPassword));
    assert.equal(result.calls.some(call=>call.path.includes('/auth/v1/token?grant_type=password')),false);
});
