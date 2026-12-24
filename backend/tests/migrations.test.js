import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { PGlite } from '@electric-sql/pglite';

it('installs fresh migrations and enforces cloud membership, counters, quota and cleanup locally', async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
  `);
  for (const name of ['001_initial_schema', '002_lifecycle_privacy_albums', '003_host_sessions']) {
    const sql = await readFile(new URL('../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');
    await db.exec(sql);
  }
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  await db.exec('SET ROLE authenticated');
  await assert.rejects(one('SELECT * FROM host_sessions'), /permission denied/);
  await db.exec('SET ROLE anon');
  await assert.rejects(one('SELECT * FROM host_sessions'), /permission denied/);
  await assert.rejects(one('SELECT * FROM events'), /permission denied/);
  await assert.rejects(one("SELECT change_membership(null,null,'leave','keep',null,1,false,null)"), /permission denied/);
  await db.exec('SET ROLE service_role');
  const host = await one("INSERT INTO hosts(email,display_name) VALUES ('a@example.test','A') RETURNING id");
  await one("INSERT INTO host_sessions VALUES ('old','access',$1,50,100)", [host.id]);
  const rotate = () => one("UPDATE host_sessions SET refresh_hash='new' WHERE refresh_hash='old' AND refresh_until>20 RETURNING host_id");
  assert.equal((await rotate()).host_id, host.id);
  assert.equal(await rotate(), undefined);
  await one("DELETE FROM host_sessions WHERE refresh_hash='new'");
  const event = await one(`INSERT INTO events(host_id,title,invite_code,starts_at,ends_at,expires_at,max_storage_bytes,allow_guest_withdraw_on_leave)
    VALUES ($1,'test','ABCDEF',now()-interval '1 hour',now()+interval '1 hour',now()+interval '1 day',5,true) RETURNING id`, [host.id]);
  const user = await one("INSERT INTO event_members(event_id,device_install_id) VALUES ($1,'device') RETURNING id", [event.id]);
  const asset = key => one(`INSERT INTO media_assets(event_id,member_id,storage_key,original_filename,mime_type,size_bytes,sha256_hash,captured_at)
    VALUES ($1,$2,$3,'file.jpg','image/jpeg',5,$4,now()) RETURNING id,guest_album_id`, [event.id,user.id,key,key.split('-')[0]]);
  const first = await asset('first');
  assert.ok(first.guest_album_id);
  await assert.rejects(asset('first-copy'), /uq_media_live_hash/);
  const second = await asset('second');
  const change = (action, media='keep', muted=false) => one(
    'SELECT change_membership($1,$2,$3,$4,$5,1,$6,null) AS result', [event.id,user.id,action,media,host.id,muted]);
  const confirm = id => one("UPDATE media_assets SET upload_status='completed' WHERE id=$1 RETURNING id", [id]);
  await change('mute','keep',true);
  await assert.rejects(confirm(first.id), /MEMBER_UPLOAD_MUTED/);
  await change('mute');
  await confirm(first.id);
  await assert.rejects(confirm(second.id), /EVENT_QUOTA_EXCEEDED/);
  assert.equal((await one('SELECT media_count FROM guest_albums')).media_count, 1);
  const { result } = await change('leave','withdraw');
  assert.deepEqual(result.withdrawnStorageKeys, ['first']);
  assert.equal(result.cancelledAssetCount, 1);
  assert.equal(Number((await one('SELECT used_storage_bytes FROM events')).used_storage_bytes), 0);
  assert.equal(Number((await one('SELECT count(*) FROM media_assets WHERE cleanup_due_at IS NOT NULL')).count), 2);
  await assert.rejects(change('leave'), /SESSION_REVOKED/);
  await change('ban');
  assert.equal((await change('unban')).result.member.status, 'left');
});
