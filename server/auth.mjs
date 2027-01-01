import { createAccountPermissions, hiddenTrialAdmin } from './accountPermissions.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

const scrypt = promisify(scryptCallback);
export const digest = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
/** A session ends after this long without a request, or 12 hours after login. */
export const SESSION_IDLE_MS = 6 * 60 * 60_000;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60_000;
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const requireValue = (condition, status, message) => { if (!condition) throw new HttpError(status, message); };
export function emailValue(value) {
  requireValue(typeof value === 'string' && value.length <= 254, 400, '請輸入有效電郵。');
  const email = value.trim().toLowerCase();
  requireValue(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 400, '請輸入有效電郵。');
  return email;
}
export function nameValue(value) {
  requireValue(typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 80, 400, '姓名須為 1–80 個字元。');
  return value.trim();
}
function passwordValue(value) {
  requireValue(typeof value === 'string' && [...value].length >= 15 && value.length <= 128, 400, '密碼須為 15–128 個字元，可使用長句。');
}
// Asynchronous memory-hard hashing; bounded concurrency limits memory use.
let hashing = 0;
async function derive(password, salt) {
  requireValue(hashing < 4, 503, '服務繁忙，請稍後重試。');
  hashing++;
  try { return await scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }); }
  finally { hashing--; }
}
async function hashPassword(password) {
  passwordValue(password);
  const salt = secret();
  return `scrypt$${salt}$${(await derive(password, salt)).toString('hex')}`;
}
async function verifyPassword(password, encoded) {
  const [, salt, expected] = (encoded ?? `scrypt$unassigned-account$${'0'.repeat(128)}`).split('$');
  const actual = await derive(typeof password === 'string' ? password.slice(0, 128) : '', salt);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}
export const publicUser = user => ({ id: user.id, email: user.email, name: user.name, role: user.role, orgId: user.org_id, platformAdmin: !!user.platform_admin, disabled: !!user.disabled, pending: !user.password_hash, createdAt: user.created_at });
/** One institution today; the column and table are here so a second one can be added later. */
export const DEFAULT_ORG_ID = 'org-default';
export const DEFAULT_ORG_NAME = '預設機構';
const SCHEMA_VERSION = 2;

export function openAuth(path, { now = Date.now } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5000 });
  if (path !== ':memory:') chmodSync(path, 0o600);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > SCHEMA_VERSION) { db.close(); throw new Error('帳號庫版本高於目前程式，拒絕降級打開。'); }
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('ADMIN','MEMBER')), disabled INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT, version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      org_id TEXT, platform_admin INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
      csrf TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS grants (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, time INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT);
    /* The institution's shared workspace, replacing the per-account rows in v1. */
    CREATE TABLE IF NOT EXISTS org_workspaces (
      org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
      snapshot TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);
  run0('INSERT OR IGNORE INTO organizations(id,name,created_at) VALUES(?,?,?)', DEFAULT_ORG_ID, DEFAULT_ORG_NAME, now());
  // A v1 database already has users; ADD COLUMN is the only way to give them an institution.
  const columns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
  if (!columns.includes('org_id')) db.exec('ALTER TABLE users ADD COLUMN org_id TEXT');
  run0('UPDATE users SET org_id=? WHERE org_id IS NULL', DEFAULT_ORG_ID);
  /*
   * Platform administrator (2026-10-19): the person running the site, above any institution's
   * administrator. Only they turn site-wide switches (which send data to Azure or to this
   * server for every institution) and only they can touch their own account. Set from the
   * server's command line, never through the API. An existing database gives the flag to its
   * first active administrator — the one `bootstrap` created — so the site is not left with
   * nobody who can turn a switch; ADD COLUMN, like org_id, keeps older programs able to read it.
   */
  if (!columns.includes('platform_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN platform_admin INTEGER NOT NULL DEFAULT 0');
    run0("UPDATE users SET platform_admin=1 WHERE id=(SELECT id FROM users WHERE role='ADMIN' AND disabled=0 ORDER BY created_at, id LIMIT 1)");
  }
  if (version < 2) {
    /*
     * The v1 store kept one whole snapshot per account. The institution now has one, so the
     * most recently written account copy becomes the seed — that is the copy the team was
     * actually using. The old rows stay in place untouched, but that does not make the upgrade
     * reversible: an older program refuses a v2 database (above). Back up before deploying
     * (server/backup.mjs) and restore the backup to go back. A fresh database has no
     * `workspaces` table at all and skips this.
     */
    const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workspaces'").get();
    if (legacy && !db.prepare('SELECT 1 FROM org_workspaces WHERE org_id=?').get(DEFAULT_ORG_ID)) {
      const latest = db.prepare('SELECT snapshot FROM workspaces ORDER BY updated_at DESC LIMIT 1').get();
      if (latest) run0('INSERT INTO org_workspaces(org_id,snapshot,version,updated_at) VALUES(?,?,?,?)', DEFAULT_ORG_ID, latest.snapshot, 1, now());
    }
    db.exec(`PRAGMA user_version=${SCHEMA_VERSION};`);
  }
  function run0(sql, ...args) { return db.prepare(sql).run(...args); }
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const audit = (actor, action, target = null) => run('INSERT INTO audit(time,actor,action,target) VALUES(?,?,?,?)', now(), actor, action, target);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const permissions = createAccountPermissions(db, { get, run, audit, transaction });
  function clean() {
    run('DELETE FROM sessions WHERE expires_at<=? OR seen_at<=?', now(), now() - SESSION_IDLE_MS);
    run('DELETE FROM grants WHERE expires_at<=?', now());
    run('DELETE FROM rate_limits WHERE expires_at<=?', now());
  }
  function limit(key, max, window = 15 * 60_000) {
    const hashed = digest(key);
    run(`INSERT INTO rate_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET
      count=CASE WHEN expires_at<=? THEN 1 ELSE count+1 END,
      expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END`, hashed, now() + window, now(), now());
    requireValue(get('SELECT count FROM rate_limits WHERE key=?', hashed).count <= max, 429, '嘗試過於頻繁，請稍後重試。');
  }
  const userById = id => get('SELECT * FROM users WHERE id=?', id);
  function grant(userId, actor, permission = 'resetPasswords') {
    const issuer = actor && userById(actor);
    if (actor) {
      const target = userById(userId);
      requireValue(issuer && !issuer.disabled && issuer.role === 'ADMIN' && issuer.org_id === target?.org_id, 403, '不能管理這個帳號。');
      assertMayManage(issuer, target);
      permissions.check(issuer, permission);
      requireValue(issuer.id !== userId || issuer.platform_admin, 403, '請使用修改密碼。');
    }
    const token = secret();
    run('DELETE FROM grants WHERE user_id=?', userId);
    run('INSERT INTO grants VALUES(?,?,?)', digest(token), userId, now() + 60 * 60_000);
    if (actor) run('INSERT INTO grant_issuers VALUES(?,?,?)', digest(token), actor, permission);
    audit(actor, 'password_link_created', userId);
    return token;
  }
  function createUser(input, actor = null) {
    const email = emailValue(input.email), name = nameValue(input.name);
    requireValue(['ADMIN', 'MEMBER'].includes(input.role), 400, '無效角色。');
    // An administrator invites into their own institution; CLI bootstrap lands in the default one.
    const actorUser = actor ? userById(actor) : undefined;
    const orgId = actorUser?.org_id ?? DEFAULT_ORG_ID;
    if (actor) {
      requireValue(actorUser && actorUser.role === 'ADMIN' && !actorUser.disabled, 403, '需要管理員權限。');
      permissions.check(actorUser, 'invite');
      if (input.role === 'ADMIN') permissions.check(actorUser, 'editRoles');
    }
    return transaction(() => {
      requireValue(!get('SELECT id FROM users WHERE email=?', email), 409, '該電郵已存在。');
      const id = randomUUID();
      run('INSERT INTO users(id,email,name,role,created_at,org_id) VALUES(?,?,?,?,?,?)', id, email, name, input.role, now(), orgId);
      audit(actor, 'user_created', id);
      return { user: publicUser(userById(id)), token: grant(id, actor, 'invite') };
    });
  }
  function session(token, touch = true) {
    if (!token || !/^[\w-]{43}$/.test(token)) return undefined;
    const row = get(`SELECT s.*, u.version FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND u.disabled=0 AND s.expires_at>? AND s.seen_at>?`, digest(token), now(), now() - SESSION_IDLE_MS);
    if (row && touch) run('UPDATE sessions SET seen_at=? WHERE hash=?', now(), row.hash);
    return row;
  }
  /** `admin`: an institution's administrator. `'platform'`: the site's platform administrator. */
  function assertSession(row, admin = false) {
    const fresh = get(`SELECT s.hash FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=?
      AND u.disabled=0 AND s.expires_at>? AND s.seen_at>?`, row.hash, now(), now() - SESSION_IDLE_MS);
    requireValue(fresh, 401, '登入已過期，請重新登入。');
    const user = userById(row.user_id);
    requireValue(!admin || user.role === 'ADMIN', 403, '需要管理員權限。');
    requireValue(admin !== 'platform' || user.platform_admin === 1, 403, '只有平台管理員可以進行這項操作。');
    return user;
  }
  /*
   * An institution's administrator manages their colleagues, not the platform administrator
   * whose account sits in the same institution: a reset link they could hand themselves, or
   * a disable, would take the platform away from the person running it.
   */
  function assertMayManage(actorUser, target) {
    requireValue(!hiddenTrialAdmin(actorUser, target), 403, '不能管理這個帳號。');
    requireValue(!target.platform_admin || actorUser.platform_admin === 1, 403, '平台管理員的帳號只可由平台管理員修改。');
  }
  /** Turned on and off from the server's command line only (server/manage.mjs). */
  function setPlatformAdmin(userId, on) {
    return transaction(() => {
      const user = userById(userId);
      requireValue(user && (!on || (user.role === 'ADMIN' && !user.disabled)), 400, '只可以把已啟用的管理員設為平台管理員。');
      run('UPDATE users SET platform_admin=?,version=version+1 WHERE id=?', on ? 1 : 0, userId);
      run('DELETE FROM sessions WHERE user_id=?', userId);
      audit(null, on ? 'platform_admin_granted' : 'platform_admin_revoked', userId);
      return publicUser(userById(userId));
    });
  }
  function newSession(userId) {
    const token = secret(), timestamp = now();
    // At most ten active sessions per account, oldest first.
    const old = all('SELECT hash FROM sessions WHERE user_id=? ORDER BY created_at DESC', userId);
    for (const row of old.slice(9)) run('DELETE FROM sessions WHERE hash=?', row.hash);
    run('INSERT INTO sessions VALUES(?,?,?,?,?,?,?)', digest(token), randomUUID(), userId, secret(), timestamp, timestamp, timestamp + SESSION_ABSOLUTE_MS);
    return { token, row: session(token) };
  }
  async function login(email, password, ip) {
    clean(); limit(`login-ip:${ip}`, 60);
    email = emailValue(email); limit(`login-email:${email}`, 10);
    const user = get('SELECT * FROM users WHERE email=?', email);
    const valid = await verifyPassword(password, user?.password_hash);
    const current = user && userById(user.id);
    if (!valid || !current || current.disabled || !current.password_hash || current.version !== user.version) {
      // Name the account when it exists, so a failure can be traced; never the password.
      audit(null, 'login_failed', user?.id ?? null);
      throw new HttpError(401, '電郵或密碼不正確，或帳號不可用。');
    }
    return transaction(() => { audit(user.id, 'login'); return newSession(user.id); });
  }
  /** Which account a password link is for, so the page can show it as the username to save. */
  function grantInfo(token, ip) {
    clean(); limit(`grant-info:${ip}`, 30);
    requireValue(typeof token === 'string' && token.length <= 64, 400, '連結無效或已過期。');
    const row = get('SELECT * FROM grants WHERE hash=? AND expires_at>?', digest(token), now());
    const user = row && userById(row.user_id);
    requireValue(user && !user.disabled, 400, '連結無效或已過期。');
    return { email: user.email, name: user.name };
  }
  async function redeem(token, password, ip) {
    clean(); limit(`redeem:${ip}`, 20);
    requireValue(typeof token === 'string' && /^[\w-]{43}$/.test(token), 400, '連結無效或已過期。');
    const hashed = await hashPassword(password);
    return transaction(() => {
      const row = get('SELECT * FROM grants WHERE hash=? AND expires_at>?', digest(token), now());
      requireValue(row && !userById(row.user_id).disabled, 400, '連結無效或已過期。');
      run('UPDATE users SET password_hash=?,version=version+1 WHERE id=?', hashed, row.user_id);
      run('DELETE FROM grants WHERE user_id=?', row.user_id);
      run('DELETE FROM sessions WHERE user_id=?', row.user_id);
      audit(row.user_id, 'password_set');
    });
  }
  async function changePassword(row, oldPassword, password) {
    const user = assertSession(row);
    permissions.check(user, 'changePassword');
    limit(`password:${user.id}`, 10);
    requireValue(await verifyPassword(oldPassword, user.password_hash), 400, '目前密碼不正確。');
    const hashed = await hashPassword(password);
    return transaction(() => {
      const current = assertSession(row);
      permissions.check(current, 'changePassword');
      requireValue(current.version === user.version, 409, '帳號已發生變化，請重新登入。');
      run('UPDATE users SET password_hash=?,version=version+1 WHERE id=?', hashed, user.id);
      run('DELETE FROM sessions WHERE user_id=?', user.id);
      run('DELETE FROM grants WHERE user_id=?', user.id);
      audit(user.id, 'password_changed');
    });
  }
  function updateUser(actor, id, input) {
    return transaction(() => {
      const actorUser = assertSession(actor, true);
      const user = userById(id);
      // Another institution's account is reported as absent, not as forbidden.
      requireValue(user && user.org_id === actorUser.org_id, 404, '帳號不存在。');
      requireValue(['ADMIN', 'MEMBER'].includes(input.role) && typeof input.disabled === 'boolean', 400, '無效帳號設定。');
      assertMayManage(actorUser, user);
      const name = nameValue(input.name);
      if (input.disabled !== !!user.disabled) permissions.check(actorUser, 'changeStatus');
      if (input.role !== user.role || name !== user.name) permissions.check(actorUser, 'editRoles');
      // Even a no-op used to bump the version, sign out the target and return their email.
      if (input.disabled === !!user.disabled && input.role === user.role && name === user.name) {
        permissions.check(actorUser, 'profiles');
        return publicUser(user);
      }
      // A platform administrator stays an administrator; the flag is taken away on the server first.
      requireValue(!user.platform_admin || input.role === 'ADMIN', 409, '平台管理員必須是管理員。請先在伺服器取消平台管理員。');
      if (user.role === 'ADMIN' && !user.disabled && user.password_hash && (input.role !== 'ADMIN' || input.disabled)) {
        requireValue(get("SELECT COUNT(*) AS n FROM users WHERE role='ADMIN' AND disabled=0 AND password_hash IS NOT NULL AND org_id=?", actorUser.org_id).n > 1, 409, '不能停用或降級最後一位已啟用管理員。');
      }
      run('UPDATE users SET role=?,disabled=?,name=?,version=version+1 WHERE id=?', input.role, Number(input.disabled), name, id);
      run('DELETE FROM sessions WHERE user_id=?', id);
      if (input.disabled) run('DELETE FROM grants WHERE user_id=?', id);
      audit(actor.user_id, 'user_updated', id);
      return publicUser(userById(id));
    });
  }
  return { db, permissions, run, get, all, clean, audit, limit, transaction, createUser, userById, session, assertSession, assertMayManage, setPlatformAdmin, login, grantInfo, redeem, changePassword, updateUser, grant,
    close: () => db.close() };
}
