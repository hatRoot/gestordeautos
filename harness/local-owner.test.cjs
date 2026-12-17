const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const storage = () => {
    const data = new Map();
    return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
};
test('Acceso local, persistencia opcional y revocación entre pestañas', async () => {
    const localStorage = storage();
    function tab() {
        const window = {};
        vm.runInNewContext(fs.readFileSync('local-owner.js','utf8'),{
            localStorage,sessionStorage:storage(),window,location:{replace(){}},
            crypto:require('node:crypto').webcrypto, TextEncoder, atob,btoa
        });
        return window.localOwner;
    }
    const a = tab(), b = tab(), password = 'Ejemplo de prueba';
    const user = {id:'a',role:'owner',full_name:'Ana Pérez',enabled:true,credential:await a.digest(password)};
    const save = () => localStorage.setItem('gestoery.localProfiles.v1',JSON.stringify([user]));
    save();
    assert.equal(await a.login('otra',password,true),false);
    assert.equal(await a.login(user.full_name,password+' ',true),false);
    assert.equal(await a.login(' ana pérez ',password,false),true);
    assert.equal(b.active(b.owner()),false);
    assert.equal(await b.login(user.full_name,password,true),true);
    assert.equal(tab().active(user),true);
    b.logout();
    assert.equal(a.active(user),false);
    assert.equal(tab().active(user),false);
    user.enabled = false;
    save();
    assert.equal(await a.login(user.full_name,password,true),false);
    user.enabled = true;
    user.role = 'admin';
    save();
    assert.equal(await a.login(user.full_name,password,true),false);
});
