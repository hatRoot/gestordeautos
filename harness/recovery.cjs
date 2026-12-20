// NODE_PATH=/tmp/ga-pg/node_modules node harness/recovery.cjs
const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const db=new PGlite();
async function run(){
    await db.exec(`
        create role anon; create role authenticated; create role service_role;
        create schema auth;
        create table auth.users(id uuid primary key,email text,phone text,email_confirmed_at timestamptz,
            phone_confirmed_at timestamptz,banned_until timestamptz,deleted_at timestamptz);
        create table public.profiles(user_id uuid primary key,role text,status text);
        insert into auth.users values (gen_random_uuid(),'User@example.org','525555555555',now(),now(),null,null);
        insert into profiles select id,'owner','active' from auth.users;
    `);
    for(let i=0;i<2;i++) await db.exec(readFileSync('supabase-recovery.sql','utf8'));
    const uid=(await db.query('select id from auth.users')).rows[0].id;
    const target=async(action='start',channel='email',contact='user@example.org')=>
        (await db.query('select recovery_target($1,$2,$3) as uid',[contact,channel,action])).rows[0].uid;
    const admin=async sql=>db.exec('reset role; '+sql+'; set role service_role');
    for(const role of ['anon','authenticated']){
        await db.exec('set role '+role);
        await assert.rejects(target(),/permission denied/);
    }
    await db.exec('set role service_role');
    const mobile=channel=>target('start',channel,'+525555555555');
    assert.equal(await target(),null);
    assert.equal(await mobile('sms'),null);
    await admin("update profiles set role='admin',status='suspended'");
    assert.equal(await target(),null);
    await admin("update profiles set status='active'; update auth.users set phone_confirmed_at=null,email_confirmed_at=null");
    assert.equal(await mobile('whatsapp'),null);
    assert.equal(await target(),null);
    await admin("update auth.users set phone_confirmed_at=now(),email_confirmed_at=now(),banned_until=now()+interval '1 hour'");
    assert.equal(await target(),null);
    await admin('update auth.users set banned_until=null');
    assert.equal(await target('start','email','other@example.org'),null);
    assert.equal(await target('finish'),null);
    assert.equal(await target(),uid);
    assert.equal(await mobile('sms'),null);
    for(const [channel,expected] of [['sms',uid],['whatsapp',uid],['sms',null]]){
        await admin("update private.recovery_limits set last_send=now()-interval '2 minutes'");
        assert.equal(await mobile(channel),expected);
    }
    for(let i=0;i<7;i++) assert.equal(await target('finish'),i<6?uid:null);
    await admin("update private.recovery_limits set since=now()-interval '16 minutes',last_send=now()-interval '11 minutes'");
    assert.equal(await target('finish'),null);
    assert.equal(await target(),uid);
    assert.equal(await target('finish'),uid);
    console.log('Recovery SQL OK');
}
run().catch(e=>{console.error(e.message,e.stack);process.exitCode=1}).finally(()=>db.close());
