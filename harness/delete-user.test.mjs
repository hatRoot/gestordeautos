import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/delete-user/index.ts';

const actor='11111111-1111-4111-8111-111111111111';
const target='22222222-2222-4222-8222-222222222222';

async function attempt({actorRole='owner',targetRole='standard',targetId=target,ownerStatus='active'}={}) {
    const calls=[];
    const handle=createHandler(key=>({SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:'anon',
        SUPABASE_SERVICE_ROLE_KEY:'service'})[key],async(url,init)=>{
        const parsed=new URL(url),path=parsed.pathname+parsed.search;
        calls.push({path,method:init.method,body:init.body&&JSON.parse(init.body),key:init.headers.apikey});
        if(path==='/auth/v1/user') return Response.json({id:actor,email:'owner@example.test'});
        if(path.endsWith('/profiles?select=user_id,role,status&user_id=eq.'+actor))
            return Response.json([{user_id:actor,role:actorRole,status:ownerStatus}]);
        if(path.endsWith('/profiles?select=user_id,email,full_name,role&user_id=eq.'+target))
            return Response.json([{user_id:target,email:'autolavado@accounts.gestor-autos.invalid',full_name:'autolavado',role:targetRole}]);
        return new Response(null,{status:204});
    });
    const response=await handle(new Request('https://example.invalid',{method:'POST',headers:{authorization:'Bearer jwt',
        'cf-connecting-ip':'203.0.113.10','user-agent':'test browser'},body:JSON.stringify({user_id:targetId})}));
    return {status:response.status,result:await response.json(),calls};
}

test('Solo owner activo puede eliminar cuentas estándar o admin y la baja queda auditada',async()=>{
    const result=await attempt();
    assert.equal(result.status,200);
    assert.equal(result.result.ok,true);
    assert.ok(result.calls.some(call=>call.path==='/auth/v1/admin/users/'+target&&call.method==='DELETE'));
    const requested=result.calls.find(call=>call.body?.action==='delete_user_requested');
    const deleted=result.calls.find(call=>call.body?.action==='delete_user');
    assert.equal(requested.body.remote_ip,'203.0.113.10');
    assert.equal(requested.body.user_agent,'test browser');
    assert.equal(deleted.body.details.username,'autolavado');
});

test('Rechaza actor no owner/inactivo, owner target y self-delete antes de borrar',async()=>{
    for(const input of [{actorRole:'admin'},{ownerStatus:'suspended'},{targetRole:'owner'},{targetId:actor}]) {
        const result=await attempt(input);
        assert.notEqual(result.status,200);
        assert.equal(result.calls.some(call=>call.method==='DELETE'),false);
    }
});
