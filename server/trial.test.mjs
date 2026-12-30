import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ORG_ID, digest, openAuth } from './auth.mjs';
import { createAuthServer } from './http.mjs';
import { createTrial } from './trial.mjs';

const admin = 'a'.repeat(32), member = 'm'.repeat(32);
const login = code => ({ action: 'login', code });

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trial-'));
  const file = join(dir, 'trial-codes.json');
  const auth = openAuth(':memory:');
  t.after(() => { auth.close(); rmSync(dir, { recursive: true, force: true }); });
  auth.run("INSERT INTO organizations VALUES('org-trial','trial',0)");
  const entries = ['ADMIN', 'MEMBER'].map((role, index) => {
    const id = 'trial-' + role;
    auth.run("INSERT INTO users(id,role,email,name,org_id,password_hash,created_at) VALUES(?,?,?,?,'org-trial','fixture',0)", id, role, role + '@example.test', role);
    return { id, role, version: 0, hash: digest(index ? member : admin), expiresAt: Date.now() + 86400000 };
  });
  writeFileSync(file, JSON.stringify(entries));
  return { auth, entries, file };
}

test('QR codes grant only a demo role, never an account login or a password reset', async t => {
  const { auth, file } = setup(t);
  const origin = 'http://localhost:5173';
  const server = createAuthServer(auth, { origin, secure: false, trialFile: file });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (body, from = origin) => fetch(base + '/api/trial', {
    method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await send(login(member), 'https://example.test')).status, 403);
  assert.equal((await send(login('x'.repeat(32)))).status, 401);
  for (const [code, role] of [[admin, 'ADMIN'], [member, 'MEMBER']]) {
    const response = await send({ ...login(code), role: 'ADMIN' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.has('set-cookie'), false);
    const data = await response.json();
    assert.deepEqual(Object.keys(data).sort(), role === 'MEMBER' ? ['expiresAt', 'role', 'showGuide', 'ticket'] : ['expiresAt', 'role', 'ticket']);
    assert.equal(data.role, role);
    const { ticket } = data;
    assert.equal((await (await send({ action: 'resume', ticket })).json()).role, role);
    for (const path of ['session', 'workspace', 'admin/users', 'workspace/key']) {
      assert.equal((await fetch(base + '/api/' + path, { headers: { cookie: 'atlas_session=' + ticket } })).status, 401);
    }
    await send({ action: 'logout', ticket });
    assert.equal((await send({ action: 'resume', ticket })).status, 401);
    assert.equal((await send(login(code))).status, 200);
  }
  for (const table of ['sessions', 'grants', 'org_workspaces', 'audit']) assert.equal(auth.get('SELECT count(*) AS n FROM ' + table).n, 0);
});

test('QR and ticket expiry, role, institution, disable, password change and withdrawal are enforced', t => {
  const { auth, entries, file } = setup(t);
  let now = Date.now();
  const exchange = createTrial(auth, file, () => now);
  const deny = input => assert.throws(() => exchange(input), { status: 401 });
  const first = exchange(login(admin));
  const resume = { action: 'resume', ticket: first.ticket };
  for (const field of ["role='MEMBER'", "org_id='org-default'", 'platform_admin=1', 'disabled=1', 'version=1', 'password_hash=NULL']) {
    auth.run("UPDATE users SET " + field + " WHERE role='ADMIN'");
    deny(login(admin)); deny(resume);
    auth.run("UPDATE users SET role='ADMIN',org_id='org-trial',platform_admin=0,disabled=0,version=0,password_hash='fixture' WHERE id='trial-ADMIN'");
  }
  now = first.expiresAt;
  deny(resume);
  const current = exchange(login(admin));
  writeFileSync(file, JSON.stringify(entries.slice(1)));
  deny(login(admin)); deny({ action: 'resume', ticket: current.ticket });
  assert.equal(exchange(login(member)).role, 'MEMBER');
  now = entries[1].expiresAt;
  deny(login(member));
  writeFileSync(file, 'broken');
  deny(login(admin));
});

test('a sponsored demo is limited to the synthetic member view and never signs in as a disabled user', t => {
  const { auth, entries, file } = setup(t);
  auth.run("UPDATE users SET disabled=1 WHERE role='MEMBER'");
  const exchange = createTrial(auth, file);
  assert.throws(() => exchange(login(member)), { status: 401 });
  const sample = { ...entries[0], hash: digest(member), sample: 'MEMBER' };
  writeFileSync(file, JSON.stringify([entries[0], sample]));
  const { ticket, role } = exchange({ ...login(member), role: 'ADMIN' });
  assert.equal(role, 'MEMBER');
  assert.equal(exchange({ action: 'resume', ticket }).role, 'MEMBER');
  assert.equal(auth.get('SELECT count(*) AS n FROM sessions').n, 0);
  assert.equal(auth.get("SELECT disabled FROM users WHERE role='MEMBER'").disabled, 1);
  writeFileSync(file, JSON.stringify([{ ...sample, sample: 'ADMIN' }]));
  assert.throws(() => exchange(login(member)), { status: 401 });
  writeFileSync(file, JSON.stringify([sample]));
  auth.run("UPDATE users SET disabled=1 WHERE role='ADMIN'");
  assert.throws(() => exchange({ action: 'resume', ticket }), { status: 401 });
  assert.throws(() => exchange(login(member)), { status: 401 });
});

test('a sponsored visitor gets a guide on entry or changed network without creating account history', t => {
  const { auth, entries, file } = setup(t);
  const sample = { ...entries[0], hash: digest(member), sample: 'MEMBER' };
  writeFileSync(file, JSON.stringify([entries[0], sample]));
  const exchange = createTrial(auth, file);
  const first = exchange(login(member), 'proxy', '192.0.2.1');
  const resume = { action: 'resume', ticket: first.ticket };
  assert.equal(first.showGuide, true);
  assert.equal(exchange(resume, 'proxy', '192.0.2.1').showGuide, false);
  assert.equal(exchange(resume, 'proxy', '192.0.2.2').showGuide, true);
  assert.equal(exchange(resume, 'proxy', '192.0.2.2').showGuide, false);
  assert.equal(exchange(login(member), 'proxy', '192.0.2.2').showGuide, true);
  exchange({ ...resume, action: 'logout' });
  assert.throws(() => exchange(resume), { status: 401 });
  for (const table of ['sessions', 'grants', 'org_workspaces', 'audit']) {
    assert.equal(auth.get('SELECT count(*) AS n FROM ' + table).n, 0);
  }
  exchange(login(admin), 'proxy');
  assert.equal(auth.get('SELECT count(*) AS n FROM audit').n, 0);
});

test('two manager scans and a sponsored member remain independent, including sign-out and grant rotation', t => {
  const { auth, entries, file } = setup(t);
  const sample = { ...entries[0], hash: digest(member), sample: 'MEMBER' };
  writeFileSync(file, JSON.stringify([entries[0], sample]));
  const exchange = createTrial(auth, file);
  const first = exchange(login(admin)), second = exchange(login(admin)), staff = exchange(login(member));
  const resume = ({ticket}) => exchange({action:'resume', ticket});
  assert.notEqual(first.ticket, second.ticket);
  exchange({action:'logout', ticket:first.ticket});
  assert.throws(() => resume(first), {status:401});
  assert.equal(resume(second).role, 'ADMIN');
  assert.equal(resume(staff).role, 'MEMBER');
  writeFileSync(file, JSON.stringify([sample]));
  assert.throws(() => resume(second), {status:401});
  assert.equal(resume(staff).role, 'MEMBER');
  for (const table of ['sessions', 'grants', 'org_workspaces', 'audit']) assert.equal(auth.get('SELECT count(*) AS n FROM ' + table).n, 0);
});

test('an ordinary password sign-in still records its audit while QR scans record none', async t => {
  const { auth, file } = setup(t);
  const password = 'a long enough demo passphrase 2026';
  const invite = auth.createUser({ email: 'sponsor@example.test', name: '發起人', role: 'ADMIN' });
  await auth.redeem(invite.token, password, 'test');
  auth.run("UPDATE users SET org_id='org-trial' WHERE id=?", invite.user.id);
  const before = auth.get('SELECT count(*) AS n FROM audit').n;
  const session = await auth.login('sponsor@example.test', password, 'test');
  assert.equal(session.row.user_id, invite.user.id);
  assert.equal(auth.get("SELECT count(*) AS n FROM audit WHERE action='login' AND actor=?", invite.user.id).n, 1);
  const exchange = createTrial(auth, file);
  exchange(login(admin), 'proxy');
  exchange(login(member), 'proxy');
  // Only the password sign-in was recorded: neither QR role writes account history.
  assert.equal(auth.get("SELECT count(*) AS n FROM audit WHERE action='trial_login'").n, 0);
  assert.equal(auth.get('SELECT count(*) AS n FROM audit').n, before + 1);
  assert.equal(auth.get('SELECT count(*) AS n FROM sessions').n, 1);
});

test('导览信号按角色给：员工票在首次进入和换网络时拿到 showGuide，管理员票永远没有', t => {
  const { auth, file } = setup(t);
  const exchange = createTrial(auth, file);
  // 这里用的是员工自己的票据，不是管理员代开的示范票。
  const staff = exchange(login(member), 'proxy', '192.0.2.1');
  const resume = { action: 'resume', ticket: staff.ticket };
  assert.equal(staff.role, 'MEMBER');
  assert.equal(staff.showGuide, true);
  assert.equal(exchange(resume, 'proxy', '192.0.2.1').showGuide, false);
  assert.equal(exchange(resume, 'proxy', '192.0.2.2').showGuide, true);
  const manager = exchange(login(admin), 'proxy', '192.0.2.1');
  const back = exchange({ action: 'resume', ticket: manager.ticket }, 'proxy', '192.0.2.2');
  assert.equal(back.role, 'ADMIN');
  assert.deepEqual(Object.keys(back).sort(), ['expiresAt', 'role']);
  for (const table of ['sessions', 'grants', 'org_workspaces', 'audit']) assert.equal(auth.get('SELECT count(*) AS n FROM ' + table).n, 0);
});

test('试用机构的密码会话被工作区守卫拒绝，机构权限也不能放宽', async t => {
  const { auth, file } = setup(t);
  const origin = 'http://localhost:5173';
  const server = createAuthServer(auth, { origin, secure: false, trialFile: file });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body, cookie, csrf } = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(method !== 'GET' ? { origin, 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    return { status: response.status, value: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const password = 'a long enough demo passphrase 2026';
  const signIn = async (email, role) => {
    const invite = auth.createUser({ email, name: role, role });
    await auth.redeem(invite.token, password, 'test');
    auth.run("UPDATE users SET org_id='org-trial' WHERE id=?", invite.user.id);
    const result = await request('/api/login', { method: 'POST', body: { email, password } });
    assert.equal(result.status, 200);
    return { id: invite.user.id, email, cookie: result.cookie, csrf: result.value.csrf };
  };
  const on = rights => Object.keys(rights).filter(key => rights[key]).sort();
  const session = async who => (await request('/api/session', who)).value.rights;
  const manager = await signIn('manager@example.test', 'ADMIN');
  const colleague = await signIn('colleague@example.test', 'ADMIN');
  assert.deepEqual(on(await session(colleague)), ['directory']);
  // 机构自己的同步开关开着也一样：拒绝来自守卫，不是来自开关。
  auth.run("INSERT OR IGNORE INTO org_features(org_id,key,enabled,updated_at) VALUES('org-trial','workspaceSync',1,0)");
  for (const [path, method] of [['/api/workspace', 'GET'], ['/api/workspace', 'PUT'], ['/api/place-search', 'GET'],
    ['/api/ai/assist', 'POST'], ['/api/photos/recognize', 'POST']]) {
    const response = await request(path, { method, ...manager, body: {} });
    assert.equal(response.status, 403, path);
    assert.equal(response.value.error, '試用帳號只提供本頁示範。', path);
  }
  // 只有平台管理员例外，因为那不是试用账号；升为平台管理员会清掉旧会话，要重新登录。
  auth.setPlatformAdmin(manager.id, true);
  const again = await request('/api/login', { method: 'POST', body: { email: manager.email, password } });
  Object.assign(manager, { cookie: again.cookie, csrf: again.value.csrf });
  const workspace = await request('/api/workspace', manager);
  assert.equal(workspace.status, 200);
  assert.deepEqual(workspace.value, {});
  // 机构权限不能放宽：就算平台管理员来改，也只留两个只读视图。
  const all = { directory: true, profiles: true, invite: true, editRoles: true, changeStatus: true, resetPasswords: true,
    audit: true, manageKey: true, changePassword: true, devices: true, revokeDevices: true };
  const put = rights => request('/api/admin/role-permissions', { method: 'PUT', ...manager, body: { orgId: 'org-trial', role: 'ADMIN', revision: 0, rights } });
  const refused = await put(all);
  assert.equal(refused.status, 403);
  assert.equal(refused.value.error, '試用機構僅可提供匿名檢視。');
  const allowed = await put({ ...all, profiles: false, invite: false, editRoles: false, changeStatus: false, resetPasswords: false,
    manageKey: false, changePassword: false, devices: false, revokeDevices: false });
  assert.equal(allowed.status, 200);
  assert.deepEqual(on(allowed.value.rights), ['audit', 'directory']);
  assert.deepEqual(on(await session(colleague)), ['audit', 'directory']);
  // 普通机构不受这条限制。
  assert.deepEqual(on(auth.permissions.policy(DEFAULT_ORG_ID, 'ADMIN').rights), Object.keys(all).sort());
});
