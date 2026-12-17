// Ejecutar desde la raíz del repo. Se usa exclusivamente PostgreSQL en memoria.
// npm install --prefix /tmp/ga-pg @electric-sql/pglite@0.6.3
// NODE_PATH=/tmp/ga-pg/node_modules node harness/automation.cjs
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const db = new PGlite({extensions: {pgcrypto}});
const run = sql => db.exec(sql);
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const rpc = async (name, ...params) => (await one(
    'select public.' + name + '(' + params.map((_,i) => '$' + (i+1)).join(',') + ') as result', params
)).result;
const uid = n => '00000000-0000-0000-0000-' + String(n).padStart(12,'0');
const login = async n => run("reset role; set test.uid='" + uid(n) + "'; set role authenticated");
const service = () => run('reset role; set role service_role');
const event = (kind, ref, id, phone = null) => rpc('record_wash_event',
    {paid:'billing',completed:'fulfillment',whatsapp:'meta'}[kind], id, ref, kind, phone);
async function test() {
    await run(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE SCHEMA auth;
        CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
            SELECT current_setting('test.uid',true)::uuid
        $$;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    `);
    for (const name of ['partners-setup','qr-prospectos','owner','rbac-setup','rbac-active',
                        'prefolios','automation','automation']) {
        await run(readFileSync('supabase-'+name+'.sql','utf8'));
    }
    await run("insert into public.partners(code,name) values('AL2','Otra sucursal')");
    for (const [i,role] of ['admin','cajero','cajero','cajero','owner','socio','cajero'].entries()) {
        await one('insert into auth.users(id) values ($1)', [uid(i)]);
        await one('insert into profiles(user_id,role,partner_id,status) select $1,$2,id,$3 from partners where code=$4',
            [uid(i),role,i===3?'suspended':'active',i===2?'AL2':'AL1']);
    }
    const phone='5544444444';
    const prospect = n => rpc('create_qr_prospect','AL1','Placas','Ana',phone,uid(n));
    await run('set role anon');
    const {folio:ref} = await prospect(10);
    assert.equal(ref,'PRO00000001');
    const other = (await prospect(11)).folio;
    await assert.rejects(event('paid',ref,'payment'),/permission denied/);
    await login(0);
    const {id} = await one('select id from referral_folios where prefolio=$1',[ref]);
    await assert.rejects(event('paid',ref,'payment'),/permission denied/);
    await assert.rejects(run('select * from wash_outbox'),/permission denied/);
    await assert.rejects(run("update referral_folios set status='concluido'"),/permission denied/);
    await assert.rejects(rpc('admin_set_folio_status',id,'concluido'),/automático/);
    assert.equal((await rpc('admin_set_folio_status',id,'en_proceso')).folio.folio,ref);
    await rpc('admin_set_folio_status',id,'no_concretado');
    await service();
    for (const kind of ['paid','completed','whatsapp']) {
        assert.equal((await event(kind,ref,'late-'+kind,phone)).code,'CASE_CLOSED');
    }
    await login(0);
    assert.equal((await one('select status from referral_folios where id=$1',[id])).status,'no_concretado');
    await rpc('admin_set_folio_status',id,'en_proceso');
    await service();
    assert.equal((await event('whatsapp',ref,'msg','5511111111')).code,'PHONE_MISMATCH');
    assert.equal((await event('completed',ref,'end')).issued,false);
    assert.equal((await event('paid',ref,'payment')).issued,false);
    assert.equal((await event('paid',other,'payment')).code,'EVENT_CONFLICT');
    assert.equal((await one('select count(*)::int as n from wash_outbox')).n,0);
    const issue = await event('whatsapp',ref,'msg',phone);
    assert.equal(issue.issued,true);
    assert.equal(issue.folio,'CL0001');
    assert.equal((await event('whatsapp',ref,'msg',phone)).duplicate,true);
    assert.equal((await event('paid',ref,'payment2')).folio,'CL0001');
    assert.equal((await one('select count(*)::int as n from wash_outbox')).n,1);
    const {token}=await one('select token from wash_outbox');
    await run("update wash_outbox set sent_at=now(),delivery_status='accepted', provider_id='test', attempts=1");
    await assert.rejects(run("update wash_outbox set token='fake'"),/permission denied/);
    await run('reset role; set role anon');
    assert.equal((await prospect(10)).folio,ref);
    const device = 'a'.repeat(64), fake = 'b'.repeat(64);
    const pass = () => rpc('get_public_wash_pass',token,device);
    await assert.rejects(rpc('get_public_wash_pass',token),/does not exist/);
    assert.equal((await rpc('get_public_wash_pass',token,null)).ok,false);
    const first=await pass();
    assert.match(first.qr_token,/^[0-9a-f]{64}$/);
    assert.equal((await pass()).qr_token,first.qr_token);
    assert.equal(Date.parse(first.qr_expires_at)-Date.parse(first.server_time),60000);
    const start = qr => rpc('start_wash_scan',qr);
    const finish = (qr,challenge) => rpc('redeem_wash_pass',qr,challenge);
    assert.equal((await rpc('get_public_wash_pass',token,fake)).code,'DEVICE_MISMATCH');
    await assert.rejects(start(first.qr_token),/permission denied/);
    await assert.rejects(finish(first.qr_token,fake),/permission denied/);
    for (const user of [0,2,3,4,5]) {
        await login(user);
        assert.equal((await start(first.qr_token)).ok,false);
        assert.equal((await finish(first.qr_token,fake)).ok,false);
        assert.equal((await one('select count(*)::int as n from wash_delivery')).n,[0,4].includes(user)?1:0);
    }
    await login(1);
    assert.equal((await start(token)).ok,false);
    await assert.rejects(rpc('redeem_wash_pass',null,'CL0001','1234'),/does not exist/);
    assert.equal((await finish(first.qr_token,fake)).ok,false);
    await run("reset role; update private.wash_qr set expires_at=now()-interval '1 second'");
    assert.equal((await one('select token from wash_outbox')).token,null);
    assert.notEqual((await one('select qr_token from private.wash_qr')).qr_token,first.qr_token);
    await login(1);
    assert.equal((await start(first.qr_token)).code,'QR_EXPIRED');
    const second=await pass();
    assert.notEqual(second.qr_token,first.qr_token);
    assert.equal((await start(first.qr_token)).ok,false);
    await run("reset role; update partners set active=false where code='AL1'");
    await login(1);
    assert.equal((await start(second.qr_token)).code,'INACTIVE_PARTNER');
    await run("reset role; update partners set active=true where code='AL1'");
    await login(1);
    const attempt=await start(second.qr_token);
    assert.equal(attempt.code,'SCAN_STARTED');
    assert.equal((await finish(second.qr_token,attempt.challenge)).ok,false);
    const stale=await pass();
    await run("reset role; update private.wash_qr set expires_at=now()-interval '1 second'");
    await login(1);
    assert.equal((await finish(stale.qr_token,attempt.challenge)).code,'QR_EXPIRED');
    const fresh=await pass();
    assert.equal(fresh.scan_active,false);
    const {challenge}=await start(fresh.qr_token);
    assert.match(challenge,/^[0-9a-f]{64}$/);
    assert.equal((await start(fresh.qr_token)).ok,false);
    await run('reset role; set role anon');
    const live=await pass();
    assert.equal(live.scan_active,true);
    assert.notEqual(live.qr_token,fresh.qr_token);
    assert.equal((await pass()).qr_token,live.qr_token);
    assert.equal((await rpc('get_public_wash_pass',token,fake)).code,'DEVICE_MISMATCH');
    await login(6);
    assert.equal((await finish(live.qr_token,challenge)).code,'SCAN_MISMATCH');
    await login(1);
    assert.equal((await finish(live.qr_token,attempt.challenge)).ok,false);
    assert.equal((await finish(live.qr_token,fake)).ok,false);
    assert.equal((await finish(live.qr_token,challenge)).ok,true);
    assert.equal((await finish(live.qr_token,challenge)).code,'ALREADY_REDEEMED');
    assert.equal((await pass()).qr_token,null);
    await run('reset role');
    assert.equal((await one('select redeemed_by from referral_folios where id=$1',[id])).redeemed_by,uid(1));
    await login(4);
    await assert.rejects(rpc('admin_regenerate_pass',id),/permission denied/);
    await assert.rejects(run('update referral_folios set redeemed_at=null'),/permission denied/);
    await service();
    assert.equal((await event('whatsapp',other,'msg2',phone)).issued,false);
    assert.equal((await event('completed',other,'end2')).issued,false);
    assert.equal((await event('paid',other,'payment3')).folio,'CL0002');
    const orders = [
        ['paid','completed','whatsapp'], ['paid','whatsapp','completed'],
        ['whatsapp','paid','completed'], ['completed','whatsapp','paid']
    ];
    for (const [i,order] of orders.entries()) {
        await run('reset role; set role anon');
        const {folio}=await prospect(20+i);
        await service();
        for (const [step,kind] of order.entries()) {
            const result=await event(kind,folio,folio+kind,kind==='whatsapp'?phone:null);
            assert.equal(result.issued,step===2);
            assert.equal((await event(kind,folio,folio+kind,kind==='whatsapp'?phone:null)).duplicate,true);
            if(step<2) assert.equal(result.folio,folio);
            else assert.match(result.folio,/^CL[0-9]{4}$/);
        }
        await run('reset role; set role anon');
        assert.equal((await prospect(20+i)).folio,folio);
    }
    await service();
    assert.equal((await one('select count(*)::int as n from wash_outbox')).n,6);
    console.log('OK: permisos, reintentos, confirmaciones, cola, QR rotativo y canje único.');
}
test().catch(err=>{ console.error(err.message,err.where,err.stack); process.exitCode=1; }).finally(()=>db.close());
