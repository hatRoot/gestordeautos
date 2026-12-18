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
        CREATE SCHEMA storage;
        CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
        CREATE TABLE storage.objects(bucket_id text, name text);
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        GRANT USAGE ON SCHEMA storage,auth TO authenticated;
        GRANT SELECT,INSERT,DELETE ON storage.objects TO authenticated;
        CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
        CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
            SELECT current_setting('test.uid',true)::uuid
        $$;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    `);
    for (const name of ['partners-setup','qr-prospectos','owner','rbac-setup','rbac-active',
                        'prefolios','automation','automation','manager-completion','manager-completion']) {
        await run(readFileSync('supabase-'+name+'.sql','utf8'));
    }
    await run("insert into public.partners(code,name) values('AL2','Otra sucursal')");
    for (const [i,role] of ['admin','cajero','cajero','cajero','owner','socio','cajero','gestor'].entries()) {
        await one('insert into auth.users(id) values ($1)', [uid(i)]);
        await one('insert into profiles(user_id,role,partner_id,status) select $1,$2,id,$3 from partners where code=$4',
            [uid(i),role,i===3?'suspended':'active',i===2?'AL2':'AL1']);
    }
    const phone='5544444444';
    const prospect = n => rpc('create_qr_prospect','AL1','Placas','Ana',phone,uid(n));
    // Fijar solo la fecha de alta en esta base efímera para cruzar medianoche de CDMX.
    await run("alter table referral_folios alter column created_at set default timestamptz '2026-12-18 05:59:59+00'");
    await run('set role anon');
    const {folio:ref} = await prospect(10);
    assert.equal(ref,'PRO17122600');
    const other = (await prospect(11)).folio;
    assert.equal(other,'PRO17122601');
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
    assert.equal(issue.folio,'CL'+ref.slice(3));
    assert.equal((await event('whatsapp',ref,'msg',phone)).duplicate,true);
    assert.equal((await event('paid',ref,'payment2')).folio,'CL'+ref.slice(3));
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
    await assert.rejects(rpc('redeem_wash_pass',null,'CL'+ref.slice(3),'1234'),/does not exist/);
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
    assert.equal((await event('paid',other,'payment3')).folio,'CL'+other.slice(3));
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
            else assert.equal(result.folio,'CL'+folio.slice(3));
        }
        await run('reset role; set role anon');
        assert.equal((await prospect(20+i)).folio,folio);
    }
    await service();
    assert.equal((await one('select count(*)::int as n from wash_outbox')).n,6);
    await run('reset role; set role anon');
    const manual = (await prospect(30)).folio;
    const close = () => rpc('admin_complete_wash_prospect',manual);
    await assert.rejects(close(), /permission denied/);
    await login(1);
    await assert.rejects(close(), /denegado/);
    await login(7);
    const lookup = () => rpc('admin_find_wash_prospect',manual);
    assert.equal((await lookup()).can_complete,true);
    const closed = await close();
    assert.equal(closed.client_folio,'CL'+manual.slice(3));
    assert.match(closed.ticket_token,/^[a-f0-9]{64}$/);
    assert.equal((await close()).ticket_token,closed.ticket_token);
    assert.equal((await lookup()).card_pending,true);
    const path = uid(7)+'/'+uid(42)+'.png';
    const attach = () => rpc('admin_attach_wash_card',manual,closed.ticket_token,path);
    await assert.rejects(attach(), /imagen privada/);
    await one("insert into storage.objects values ('gestoery-client-cards-private',$1)",[path]);
    assert.equal((await attach()).ok,true);
    assert.equal((await lookup()).card_pending,false);
    assert.equal((await close()).ticket_token,null);
    await run('delete from storage.objects');
    await login(0);
    for (const q of ['Ana',phone,'Placas',manual,closed.client_folio]) {
        assert.ok(await one('select * from admin_search_wash_passes($1) where prefolio=$2',[q,manual]));
    }
    const replacement = await rpc('admin_reissue_wash_pass',manual);
    assert.notEqual(replacement.ticket_token,closed.ticket_token);
    assert.equal(replacement.client_folio,closed.client_folio);
    assert.equal((await rpc('get_public_wash_pass',closed.ticket_token,device)).ok,false);
    await run('reset role');
    assert.ok(await one('select name from storage.objects where name=$1',[path]));
    assert.equal((await one('select count(*)::int as n from wash_outbox')).n,7);
    await run("alter table referral_folios alter column created_at set default timestamptz '2026-12-18 06:00:00+00'");
    await run('set role anon');
    assert.equal((await prospect(10)).folio,ref);
    assert.equal((await prospect(100)).folio,'PRO18122600');
    await run("reset role; delete from referral_folios where prefolio='PRO18122600'");
    await run(readFileSync('supabase-prefolios.sql','utf8'));
    await run('set role anon');
    for (let n=1; n<=99; n++) {
        assert.equal((await prospect(100+n)).folio,'PRO181226'+String(n).padStart(2,'0'));
    }
    await assert.rejects(prospect(200), /Se agotaron los folios/);
    assert.equal((await prospect(199)).folio,'PRO18122699');
    console.log('OK: medianoche CDMX, reinicio en 00, sin reciclaje ni desbordamiento tras 99.');
    console.log('OK: cierre del gestor, tarjeta privada, búsqueda y reposición.');
    console.log('OK: permisos, reintentos, confirmaciones, cola, QR rotativo y canje único.');
}
test().catch(err=>{ console.error(err.message,err.where,err.stack); process.exitCode=1; }).finally(()=>db.close());
