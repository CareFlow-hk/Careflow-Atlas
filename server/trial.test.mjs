import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, openAuth } from './auth.mjs';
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
