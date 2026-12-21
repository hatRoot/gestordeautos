// NODE_PATH=/tmp/ga-pg/node_modules node harness/root.cjs
const {PGlite} = require('@electric-sql/pglite');
const {pgcrypto} = require('@electric-sql/pglite/contrib/pgcrypto');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const db = new PGlite({extensions:{pgcrypto}});
const run = sql => db.exec(sql);
const scalar = async (sql,args=[]) => Object.values((await db.query(sql,args)).rows[0])[0];
async function test(){
    await run(`
        create role anon; create role authenticated; create role service_role; create role supabase_auth_admin;
        create schema auth; create schema extensions;
        create extension pgcrypto with schema extensions;
        create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz);
        create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz default now());
        create function auth.uid() returns uuid language sql as $$select current_setting('test.uid')::uuid$$;
        create function auth.jwt() returns jsonb language sql as $$select current_setting('test.jwt')::jsonb$$;
    `);
    for(const script of ['partners-setup','qr-prospectos','owner','rbac-setup','rbac-active','root','root']){
        await run(readFileSync('supabase-'+script+'.sql','utf8'));
    }
    const uid=crypto.randomUUID(), sid=crypto.randomUUID(), email='test@example.org', password=crypto.randomUUID();
    const hook=()=>scalar("select public.root_token_hook($1)->'claims'->>'role'",[{user_id:uid,claims:{session_id:sid,email,role:'authenticated'}}]);
    await db.query('insert into auth.users values ($1,$2,now(),null)',[uid,email]);
    await scalar('select private.invite_root($1)',[email]);
    assert.equal(await scalar('select count(*)::int from profiles'),0);
    assert.equal(await hook(),'root_pending');
    await run("set test.uid='"+uid+"'; set test.jwt='"+JSON.stringify({session_id:sid})+"'; set role authenticated");
    await assert.rejects(run('select * from private.root_account'));
    await assert.rejects(run("select check_root_login('invalid')"));
    const change=()=>scalar('select change_root_password($1)',['2468']);
    assert.equal(await change(),false);
    await run('reset role');
    await db.query('insert into auth.sessions(id,user_id) values ($1,$2)',[sid,uid]);
    await run('set role service_role');
    const check=p=>scalar('select check_root_login($1,$2)',[p,sid]);
    assert.equal(await check('bad'),null);
    assert.equal(await check(password),email);
    await run('reset role');
    assert.equal(await hook(),'authenticated');
    assert.equal(await scalar('select role from profiles'),'owner');
    await assert.rejects(run('delete from profiles'),/protegida/);
    await assert.rejects(run("update profiles set role='admin'"),/protegida/);
    await assert.rejects(run('delete from auth.users'));
    await assert.rejects(run("update auth.users set email='other@example.org'"),/protegida/);
    await run('set role authenticated');
    assert.equal(await change(),true);
    await run('set role service_role');
    assert.equal(await check(password),null);
    assert.equal(await check('2468'),email);
    console.log('Root SQL OK');
}
test().catch(e=>{console.error(e.stack||e.message,e.where);process.exitCode=1}).finally(()=>db.close());
