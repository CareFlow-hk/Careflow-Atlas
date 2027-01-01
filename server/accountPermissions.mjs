import { requireValue } from './auth.mjs';

// Upper bounds are independent of a platform administrator's per-organisation choices.
// A MEMBER can never call an administration endpoint. The platform role is CLI-only.
const personal = ['changePassword', 'devices', 'revokeDevices'];
const admin = ['directory', 'profiles', 'invite', 'editRoles', 'changeStatus', 'resetPasswords', 'audit', 'manageKey', ...personal];
const roleKeys = { ADMIN: admin, MEMBER: personal };
const needs = {
  profiles: 'directory', invite: 'profiles', editRoles: 'profiles',
  changeStatus: 'profiles', resetPasswords: 'profiles', revokeDevices: 'devices',
};
const allowed = (keys, orgId) => Object.fromEntries(keys.map(key => [key, orgId !== 'org-trial' || key === 'directory']));
// Shared trial passwords may at most read anonymised summaries, including when
// a policy predates this restriction. QR visitors have no account session at all.
const available = (orgId, key) => orgId !== 'org-trial' || key === 'directory' || key === 'audit';
const deny = '沒有這項帳號操作權限。';

export function createAccountPermissions(db, { get, run, audit, transaction }) {
  db.exec(`CREATE TABLE IF NOT EXISTS account_permissions (
    org_id TEXT NOT NULL REFERENCES organizations(id), role TEXT NOT NULL CHECK(role IN ('ADMIN','MEMBER')),
    settings TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(org_id,role));
    CREATE TABLE IF NOT EXISTS grant_issuers (
    hash TEXT PRIMARY KEY REFERENCES grants(hash) ON DELETE CASCADE,
    issuer TEXT NOT NULL REFERENCES users(id), permission TEXT NOT NULL);`);

  function policy(orgId, role) {
    const row = get('SELECT settings,revision FROM account_permissions WHERE org_id=? AND role=?', orgId, role);
    const keys = roleKeys[role];
    const settings = row ? JSON.parse(row.settings) : allowed(keys, orgId);
    // Unknown/missing permissions in saved policies never open new operations implicitly.
    const rights = Object.fromEntries(keys.map(key => [key, available(orgId, key) && settings[key] === true]));
    for (const [child, parent] of Object.entries(needs)) if (child in rights && !rights[parent]) rights[child] = false;
    return { rights, revision: row?.revision ?? 0 };
  }
  function forUser(user) {
    return user.platform_admin === 1 ? allowed(admin) : policy(user.org_id, user.role).rights;
  }
  function check(user, key) {
    requireValue(forUser(user)[key] === true, 403, deny);
  }
  function update(actor, { orgId, role, rights, revision }) {
    requireValue(actor.platform_admin === 1 && actor.role === 'ADMIN', 403, deny);
    requireValue(typeof orgId === 'string' && get('SELECT 1 FROM organizations WHERE id=?', orgId), 400, '機構不存在。');
    requireValue(typeof role === 'string' && Object.hasOwn(roleKeys, role), 400, '角色無效。');
    const keys = roleKeys[role];
    requireValue(rights && typeof rights === 'object' && !Array.isArray(rights) && Object.keys(rights).length === keys.length &&
      keys.every(key => Object.hasOwn(rights, key) && typeof rights[key] === 'boolean'), 400, '權限清單無效。');
    requireValue(keys.every(key => !rights[key] || available(orgId, key)), 403, '試用機構僅可提供匿名檢視。');
    for (const [child, parent] of Object.entries(needs)) requireValue(!rights[child] || rights[parent], 400, '請先開啟所需的檢視權限。');
    return transaction(() => {
      const current = policy(orgId, role);
      requireValue(current.revision === revision, 409, '權限已被其他人更新，請重新開啟設定。');
      const changes = keys.filter(key => current.rights[key] !== rights[key]);
      if (!changes.length) return current;
      run(`INSERT INTO account_permissions VALUES(?,?,?,?) ON CONFLICT(org_id,role)
        DO UPDATE SET settings=excluded.settings,revision=excluded.revision`, orgId, role, JSON.stringify(rights), revision + 1);
      // A previously issued invitation/reset must not outlive the corresponding permission.
      for (const key of changes) {
        if (!rights[key] && ['invite', 'resetPasswords'].includes(key)) {
          run(`DELETE FROM grants WHERE hash IN (SELECT g.hash FROM grant_issuers g JOIN users u ON u.id=g.issuer
            WHERE u.org_id=? AND u.role=? AND u.platform_admin=0 AND g.permission=?)`, orgId, role, key);
        }
        audit(actor.id, rights[key] ? 'permission_enabled' : 'permission_disabled', role + '.' + key + '@' + orgId);
      }
      // Remove stale profile tables from active clients on their next session check.
      // Platform sessions are never governed by an institution's policy.
      if (changes.some(key => !rights[key])) run(`DELETE FROM sessions WHERE user_id IN
        (SELECT id FROM users WHERE org_id=? AND role=? AND platform_admin=0)`, orgId, role);
      return policy(orgId, role);
    });
  }
  return { policy, forUser, update, check };
}

// A personal administrator in the demonstration institution must not be listed or
// managed by another trial admin, even when the platform opens member management.
export function hiddenTrialAdmin(viewer, target) {
  return viewer.org_id === 'org-trial' && !viewer.platform_admin && viewer.id !== target.id && target.role === 'ADMIN';
}
