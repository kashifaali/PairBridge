import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const runtime = process.env.PAIRBRIDGE_PGLITE_MODULE;
if (!runtime) { throw new Error('Set PAIRBRIDGE_PGLITE_MODULE to the installed @electric-sql/pglite dist/index.js.'); }
const { PGlite } = await import(pathToFileURL(runtime).href);

const migrations = process.argv.slice(2);
assert.ok(migrations.length, "Pass the PairBridge migration paths in order.");
const db = new PGlite();
const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const c = '33333333-3333-4333-8333-333333333333';
const literals = ids => ids.map(id => "('" + id + "')").join(',');
await db.exec(`
 create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; grant usage on schema auth to authenticated;
 create table auth.users(id uuid primary key);
 create table auth.identities(user_id uuid, provider text, provider_id text, identity_data jsonb, created_at timestamptz default now());
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
 insert into auth.users values ${literals([a,b,c])};
 insert into auth.identities(user_id,provider,provider_id,identity_data) values
 ('${a}','github','101','{"user_name":"AliceDev"}'),('${b}','github','102','{"user_name":"BobDev"}'),('${c}','github','103','{"user_name":"ThirdDev"}');
`);
for (const migration of migrations) { await db.exec(await fs.readFile(migration,'utf8')); }
async function role(name, user = '') {
 await db.exec('reset role');
 await db.query("select set_config('test.uid',$1,false)",[user]);
 await db.exec('set role ' + name);
}
async function value(query, params) { return (await db.query(query,params)).rows[0]?.result; }
async function actor(id) { await role('authenticated',id); }
async function rpc(call, params) { return value('select public.pb_' + call + ' as result',params); }
async function count(table) { return Number(await value('select count(*) as result from public.'+table)); }

await role('anon');
for (const table of ['profiles','session_requests','connections']) { await assert.rejects(count(table),/permission denied/); }
await assert.rejects(rpc("search_profiles('Al')"),/permission denied/);
console.log('PASS anonymous cannot read tables or call search');

for (const id of [a,b,c]) { await actor(id); assert.equal((await rpc('sync_profile()')).user_id,id); }
await actor(a);
assert.equal(await count('profiles'),1);
await assert.rejects(db.query("update public.profiles set username='forged'"),/permission denied/);
assert.equal((await rpc("search_profiles('bOB')"))[0].username,'BobDev');
await db.exec('reset role');
await db.query("update public.profiles set discoverable=false where user_id=$1",[c]);
await actor(a);
assert.deepEqual(await rpc("search_profiles('third')"),[]);
await assert.rejects(rpc('send_request($1)',[a]),/INVALID_RECIPIENT/);
await assert.rejects(rpc('send_request($1)',[c]),/PROFILE_UNAVAILABLE/);
console.log('PASS verified profile, case-insensitive discovery, hide, identity write protection');
if (migrations.length > 1) {
 assert.equal((await rpc("search_profiles('bob')"))[0].online,false);
 assert.equal((await rpc('activity()')).self_online,false);
 await actor(b);
 await rpc('heartbeat()');
 assert.equal((await rpc('activity()')).self_online,true);
 await actor(a);
 assert.equal((await rpc("search_profiles('bob')"))[0].online,true);
 await assert.rejects(db.query('update pairbridge_private.presence set seen_at=now()'),/permission denied/);
 await db.exec('reset role');
 await db.query("update pairbridge_private.presence set seen_at=now()-interval '51 seconds' where user_id=$1",[b]);
 await actor(a);
 assert.equal((await rpc("search_profiles('bob')"))[0].online,false);
 console.log('PASS profile online flag, heartbeat expiration and direct write protection');
}


const first = await rpc('send_request($1)',[b]);
assert.equal(first.status,'pending');
await assert.rejects(rpc("respond_request($1,'accepted')",[first.id]),/REQUEST_UNAVAILABLE/);
await assert.rejects(rpc('claim_request($1,$2,$3)',[first.id,a,b]),/permission denied/);
await actor(c);
assert.equal(await count('session_requests'),0);
assert.equal(await count('connections'),0);
await assert.rejects(db.query("insert into public.session_requests(requester_id,recipient_id,status) values ($1,$2,'accepted')",[a,b]),/permission denied/);
await assert.rejects(rpc("respond_request($1,'accepted')",[first.id]),/REQUEST_UNAVAILABLE/);
await actor(b);
assert.deepEqual(await rpc('send_request($1)',[a]),{id:first.id,status:'pending',duplicate:true});
assert.equal((await rpc('activity()')).requests[0].peer_online,false);
await assert.rejects(rpc("respond_request($1,'cancelled')",[first.id]),/REQUEST_UNAVAILABLE/);
await actor(a); await rpc('heartbeat()');
await actor(b); assert.equal((await rpc('activity()')).requests[0].peer_online,true);
assert.equal(await rpc("respond_request($1,'accepted')",[first.id]),'accepted');
assert.equal(await count('connections'),1);
assert.equal((await rpc('activity()')).connections[0].username,'AliceDev');
await actor(a);
assert.equal((await rpc('activity()')).connections[0].username,'BobDev');
await role('service_role');
assert.equal(await rpc('claim_request($1,$2,$3)',[first.id,a,c]),null);
assert.deepEqual(await rpc('claim_request($1,$2,$3)',[first.id,a,b]),{requester:'AliceDev',recipient:'BobDev'});
assert.equal(await rpc('claim_request($1,$2,$3)',[first.id,a,b]),null);
console.log('PASS two-user RLS, durable offline request, duplicate reversal, authorization, recent connections, single-use claim');

await actor(a);
const second = await rpc('send_request($1)',[b]); assert.notEqual(second.id,first.id);
assert.equal(await rpc("respond_request($1,'cancelled')",[second.id]),'cancelled');
const third = await rpc('send_request($1)',[b]);
await db.exec('reset role');
await db.query("update public.session_requests set expires_at=now()-interval '1 second' where id=$1",[third.id]);
await actor(b); assert.equal(await rpc("respond_request($1,'accepted')",[third.id]),'expired');
const fourth = await rpc('send_request($1)',[a]);
await actor(a); assert.equal(await rpc("respond_request($1,'declined')",[fourth.id]),'declined');
await db.exec('reset role');
await db.query(`update auth.identities set identity_data='{"user_name":"AliceRenamed"}' where user_id=$1`,[a]);
await actor(a);
assert.equal((await rpc('sync_profile()')).username,'AliceRenamed');
assert.equal(await count('profiles'),1);
assert.equal(await count('connections'),1);
await actor(b);
assert.equal((await rpc("search_profiles('alice')"))[0].username,'AliceRenamed');
for (let i=0;i<29;i++) { await rpc("search_profiles('alice')"); }
await assert.rejects(rpc("search_profiles('alice')"),/RATE_LIMITED/);
console.log('PASS new request, cancel/decline, expiry, same identity after rename, search rate limit');
await db.close();
