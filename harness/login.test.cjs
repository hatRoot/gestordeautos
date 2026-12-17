const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const source = readFileSync('supabase-client.js','utf8');
const missingStatus = {code:'42703',message:'column profiles.status does not exist'};
const admin = {user_id:'test-id',role:'admin'};

async function profile(first, legacy, permission) {
    const client = {
        auth:{getSession:async()=>({data:{session:{user:{id:admin.user_id}}}})},
        from(table) {
            assert.equal(table,'profiles');
            return {
                select(fields) {
                    this.modern = fields.includes('status');
                    return this;
                },
                eq(field,id) {
                    assert.equal(field,'user_id');
                    assert.equal(id,admin.user_id);
                    return this;
                },
                maybeSingle() {
                    if (this.modern) return first;
                    assert.ok(legacy, 'Consulta antigua inesperada');
                    return legacy;
                }
            };
        },
        rpc(name) {
            assert.equal(name,'is_admin');
            assert.ok(permission,'Autorización antigua inesperada');
            return permission;
        }
    };
    const window = {supabase:{createClient:()=>client}};
    vm.runInNewContext(source,{window});
    return window.gaSupabase.getProfile();
}

test('El esquema anterior exige perfil propio y autorización del servidor',async()=>{
    const first={error:missingStatus};
    for (const role of ['admin','owner']) {
        const result=await profile(first,{data:{...admin,role}},{data:true});
        assert.equal(result.role,role);
        assert.equal(result.status,'active');
    }
    for (const data of [null,{...admin,user_id:'otro'},{...admin,role:'partner'},{...admin,role:'cajero'}]) {
        assert.equal((await profile(first,{data})).role,'unauthorized');
    }
    for (const response of [{data:false},{data:null},{error:{message:'denegado'}}]) {
        assert.equal((await profile(first,{data:admin},response)).role,'unauthorized');
    }
});

test('Una suspensión u otro error no activa la compatibilidad',async()=>{
    for (const error of [{code:'42501',message:'denegado'},{code:'42703',message:'column profiles.role does not exist'}]) {
        assert.equal((await profile({error})).role,'unauthorized');
    }
    assert.equal((await profile({data:{...admin,status:'suspended'}})).role,'unauthorized');
    assert.equal((await profile({data:{...admin,status:'active'}})).role,'admin');
});
