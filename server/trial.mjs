import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { digest, requireValue } from './auth.mjs';

const invalid = '試用已結束或二維碼無效，請向邀請人索取有效的二維碼。';
const duration = 2 * 60 * 60 * 1000;

// This ticket can only reopen the synthetic demo in this tab. Never insert a trial
// ticket in sessions or grants, even if the corresponding user is an administrator.
export function createTrial(auth, path, now = Date.now) {
  const tickets = new Map();
  // This signal only schedules a tutorial. Never use a forwarded hint for authorisation.
  // Process-local key and ticket-specific input keep separate visitors unlinkable.
  const pepper = randomBytes(32);
  const network = (key, hint) => createHmac('sha256', pepper).update(key + ':' + hint).digest('hex');
  return (body, ip, hint = ip) => {
    const time = now();
    const key = typeof body.ticket === 'string' ? digest(body.ticket) : '';
    if (body.action === 'logout') {
      tickets.delete(key);
      return { ok: true };
    }
    const login = body.action === 'login';
    requireValue(login || body.action === 'resume', 400, '無效操作。');
    if (login) auth.limit('trial-login:' + ip, 300);
    const ticket = tickets.get(key);
    if (login) requireValue(typeof body.code === 'string' && /^[\w-]{32}$/.test(body.code), 401, invalid);
    else requireValue(ticket && ticket.expiresAt > time, 401, invalid);
    // Re-read the two hashes so removing or rotating a code also revokes outstanding tickets.
    let grants;
    try { grants = JSON.parse(readFileSync(path, 'utf8')); }
    catch { requireValue(false, 401, invalid); }
    const hash = login ? digest(body.code) : ticket.hash;
    const grant = Array.isArray(grants) && grants.find(entry => entry?.hash === hash);
    requireValue(grant && Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > time &&
      ['ADMIN', 'MEMBER'].includes(grant.role) && typeof grant.id === 'string', 401, invalid);
    const user = auth.userById(grant.id);
    requireValue(user && user.org_id === 'org-trial' && user.role === grant.role &&
      user.version === grant.version && !user.platform_admin && !user.disabled && user.password_hash, 401, invalid);
    // The trial administrator can sponsor an independent synthetic member view.
    // No member account is used. Suspending the sponsor revokes both demo codes.
    const sample = grant.sample === 'MEMBER';
    requireValue(grant.sample === undefined || (sample && user.role === 'ADMIN'), 401, invalid);
    const role = sample ? 'MEMBER' : user.role;
    if (!login) requireValue(role === ticket.role && user.id === ticket.sponsor, 401, invalid);
    if (!login) {
      const view = { role, expiresAt: Math.min(ticket.expiresAt, grant.expiresAt) };
      if (sample) {
        const signal = network(key, hint);
        view.showGuide = ticket.network !== signal;
        ticket.network = signal;
      }
      return view;
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(time + duration, grant.expiresAt);
    for (const [id, value] of tickets) if (value.expiresAt <= time) tickets.delete(id);
    requireValue(tickets.size < 5000, 429, '試用人數已滿，請稍後再試。');
    // The sponsored preview opens a public synthetic dataset. It performs no user login.
    // Account-backed trials and all ordinary password logins keep their existing audit.
    const id = digest(token);
    if (!sample) auth.audit(null, 'trial_login', user.id);
    tickets.set(id, { hash, expiresAt, role, sponsor: user.id, network: sample ? network(id, hint) : undefined });
    return { role, expiresAt, ticket: token, ...(sample ? { showGuide: true } : {}) };
  };
}
