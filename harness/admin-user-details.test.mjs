import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../supabase/functions/admin-user-details/index.ts';

const ownerId='11111111-1111-4111-8111-111111111111';
const userId='22222222-2222-4222-8222-222222222222';

async function attempt(role='owner') {
    const calls=[];
    const handle=createHandler(key=>({SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service'})[key],async url=>{
        const parsed=new URL(url);
        calls.push(parsed.pathname+parsed.search);
        if(parsed.pathname==='/auth/v1/user') return Response.json({id:ownerId});
        if(parsed.pathname==='/rest/v1/profiles' && parsed.search.includes(ownerId)) {
            return Response.json([{user_id:ownerId,role,status:'active'}]);
        }
        if(parsed.pathname==='/rest/v1/profiles') return Response.json([{user_id:userId,full_name:'Usuario',role:'ventas',status:'active'}]);
        return Response.json({id:userId,phone:'+525555555555',email_confirmed_at:'2026-01-01',phone_confirmed_at:null,last_sign_in_at:null});
    });
    const response=await handle(new Request('https://example.invalid',{method:'POST',headers:{authorization:'Bearer jwt'},body:JSON.stringify({user_id:userId})}));
    return {status:response.status,result:await response.json(),calls};
}

test('Solo el propietario activo puede ver datos privados de Auth de un usuario',async()=>{
    assert.equal((await attempt('admin')).status,403);
});

test('Detalle devuelve atributos seguros sin credenciales ni tokens',async()=>{
    const {status,result,calls}=await attempt();
    assert.equal(status,200);
    assert.equal(result.ok,true);
    assert.equal(result.user.phone,'+525555555555');
    assert.equal(result.user.role,'ventas');
    assert.equal(JSON.stringify(result).includes('access_token'),false);
    assert.ok(calls.some(path=>path.startsWith('/auth/v1/admin/users/'+userId)));
});
