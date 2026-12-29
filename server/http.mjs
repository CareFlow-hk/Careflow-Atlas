import { isIP } from 'node:net';
import { createServer } from 'node:http';
import { createPhotoService, PHOTO_BODY_LIMIT } from './photos.mjs';
import { createFeatureStore, FEATURES } from './features.mjs';
import { listOrgs } from './orgs.mjs';
import { createWorkspaceStore, WORKSPACE_BODY_LIMIT } from './workspace.mjs';
import { createWorkspaceKeyStore } from './workspaceKey.mjs';
import { createAiService, AI_BODY_LIMIT } from './aiProxy.mjs';
import { createAiRequestStore } from './aiRequests.mjs';
import { createPlaceSearch } from './placeSearch.mjs';
import { hiddenTrialAdmin } from './accountPermissions.mjs';
import { createTrial } from './trial.mjs';
import { HttpError, requireValue, publicUser, SESSION_IDLE_MS } from './auth.mjs';

// The password route still uses normal authentication and audit. An older client
// with a trial employee session must not sync records or submit content for processing.
function requireWorkspaceAccess(user) {
  requireValue(user.org_id !== 'org-trial' || user.role !== 'MEMBER', 403, '員工試用只提供本頁示範。');
}

export function createAuthServer(auth, { origin, secure = true, trustProxy = false, trialFile, photos = createPhotoService(), features = createFeatureStore(auth), workspace = createWorkspaceStore(auth), keys = createWorkspaceKeyStore(auth), aiProxy = createAiService(), aiRequests = createAiRequestStore(auth), places = createPlaceSearch() }) {
  const trial = trialFile && createTrial(auth, trialFile);
  requireValue(new URL(origin).origin === origin, 500, 'APP_ORIGIN 必須是完整 origin，不帶路徑或末尾斜線。');
  requireValue(!secure || origin.startsWith('https://'), 500, '安全 Cookie 需要 HTTPS APP_ORIGIN。');
  const cookieName = secure ? '__Host-atlas_session' : 'atlas_session';
  const cookie = (token, maxAge = 43200) => `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
  const view = row => {
    const user = auth.userById(row.user_id);
    return { user: publicUser(user), rights: auth.permissions.forUser(user), csrf: row.csrf, expiresAt: row.expires_at };
  };
  const link = token => `${origin}/#set-password=${token}`;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const url = new URL(req.url, origin);
      const path = url.pathname;
      if (req.method === 'GET' && path === '/api/health') {
        auth.get('SELECT 1'); return send(res, 200, { ok: true });
      }
      requireValue(path.startsWith('/api/'), 404, '找不到接口。');
      const mutation = req.method !== 'GET';
      if (mutation) {
        requireValue(req.headers.origin === origin, 403, '請求來源不匹配。');
        requireValue(req.headers['content-type']?.split(';')[0] === 'application/json', 415, '需要 JSON 請求。');
      }
      requireValue(!req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']), 403, '不允許跨站請求。');
      const photoRequest = req.method === 'POST' && path === '/api/photos/recognize';
      const workspaceRequest = req.method === 'PUT' && path === '/api/workspace';
      const aiRequest = req.method === 'POST' && path === '/api/ai/assist';
      // Authorize before allocating the larger upload buffer.
      if (photoRequest || workspaceRequest || aiRequest) {
        const token = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
        const session = auth.session(token);
        requireValue(session, 401, '請登入後繼續。');
        requireValue(req.headers['x-csrf-token'] === session.csrf, 403, '請求校驗失敗，請重新整理頁面。');
        const user = auth.assertSession(session);
        requireWorkspaceAccess(user);
        if (photoRequest) {
          // Off unless an administrator turned it on: no photo leaves for Azure otherwise.
          requireValue(features.enabled('photoIntake'), 403, '照片回錄未開啟，請聯絡管理員。');
          auth.limit(`photo:${user.id}`, 40);
        }
        if (workspaceRequest) {
          requireValue(features.enabled('workspaceSync', user.org_id), 403, '跨裝置同步未開啟，資料只存在這部裝置。');
          auth.limit(`workspace:${user.id}`, 1200);
        }
        if (aiRequest) {
          // Off unless the platform administrator turned it on for this institution: with the
          // switch off, nothing reaches Azure and the request is refused here (doc 5.2 step 2).
          requireValue(features.enabled('aiAssistant', user.org_id), 403, 'AI 助手未開啟，請聯絡平台管理員。');
          auth.limit(`ai:${user.id}`, 30);
        }
      }
      const bodyLimit = aiRequest ? AI_BODY_LIMIT : workspaceRequest ? WORKSPACE_BODY_LIMIT : photoRequest ? PHOTO_BODY_LIMIT : 8192;
      let body = {};
      if (mutation) {
        requireValue(!req.headers['content-length'] || Number(req.headers['content-length']) <= bodyLimit, 413, '請求過大。');
        const chunks = []; let length = 0;
        for await (const chunk of req) { length += chunk.length; requireValue(length <= bodyLimit, 413, '請求過大。'); chunks.push(chunk); }
        try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new HttpError(400, 'JSON 格式不正確。'); }
        requireValue(body && typeof body === 'object' && !Array.isArray(body), 400, '無效請求。');
      }
      // Only enable behind the bundled proxy, which overwrites this header.
      const ip = trustProxy ? String(req.headers['x-real-ip'] ?? req.socket.remoteAddress) : req.socket.remoteAddress;
      if (trial && req.method === 'POST' && path === '/api/trial') {
        const header = req.headers['cf-connecting-ip'];
        const hint = trustProxy && typeof header === 'string' && isIP(header) ? header : ip;
        return send(res, 200, trial(body, ip, hint));
      }
      if (req.method === 'POST' && path === '/api/login') {
        const result = await auth.login(body.email, body.password, ip);
        res.setHeader('Set-Cookie', cookie(result.token)); return send(res, 200, view(result.row));
      }
      if (req.method === 'POST' && path === '/api/grant-info') return send(res, 200, auth.grantInfo(body.token, ip));
      if (req.method === 'POST' && path === '/api/set-password') {
        await auth.redeem(body.token, body.password, ip);
        res.setHeader('Set-Cookie', cookie('', 0)); return send(res, 200, { ok: true });
      }
      const token = req.headers.cookie?.split(';').map(v => v.trim()).find(v => v.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
      const row = auth.session(token);
      requireValue(row, 401, '請登入後繼續。');
      if (mutation) requireValue(req.headers['x-csrf-token'] === row.csrf, 403, '請求校驗失敗，請重新整理頁面。');
      const user = auth.assertSession(row);
      if (path === '/api/workspace' || path.startsWith('/api/workspace/') || path === '/api/place-search') {
        requireWorkspaceAccess(user);
      }
      if (req.method === 'GET' && path === '/api/features') return send(res, 200, { features: features.all(user.org_id) });
      if (req.method === 'GET' && path === '/api/photos/status') return send(res, 200, { ...photos.status(), enabled: features.enabled('photoIntake') });
      /*
       * The AI assistant's only door out (server/aiProxy.mjs). The browser says what it wants
       * read; the server decides the endpoint, the deployment, `store:false` and the prompt,
       * so a modified page cannot widen what is sent. The status carries no part of the key,
       * which is why it stays visible even while the switch is off.
       */
      if (req.method === 'GET' && path === '/api/ai/status') return send(res, 200, { ...aiProxy.status(), enabled: features.enabled('aiAssistant', user.org_id) });
      /*
       * Building-name search. Off unless the platform turned it on for this institution: the
       * words typed into the box leave for an outside service, so the switch is enforced
       * here and not by hiding the box (CLAUDE.md §6). The query is not audited and not
       * logged — a search box invites 「5樓B室」 as readily as a building name.
       */
      if (req.method === 'GET' && path === '/api/place-search') {
        requireValue(features.enabled('placeSearch', user.org_id), 403, '大廈名稱搜尋未開啟，請聯絡平台管理員。');
        auth.limit(`place:${user.id}`, 60);
        const controller = new AbortController();
        const abort = () => { if (!res.writableEnded) controller.abort(); };
        res.on('close', abort);
        try { return send(res, 200, await places.search(url.searchParams.get('q') ?? '', controller.signal)); }
        finally { res.off('close', abort); }
      }
      if (aiRequest) {
        const controller = new AbortController();
        const abort = () => { if (!res.writableEnded) controller.abort(); };
        res.on('close', abort);
        try {
          const result = await aiProxy.assist(body, user, controller.signal);
          aiRequests.record(result, user, result.kind);
          // Metadata only: who, which model, when. Never the prompt or the answer.
          auth.audit(user.id, 'ai_assist', result.aiAssist.requestId);
          return send(res, 200, result);
        } finally { res.off('close', abort); }
      }
      if (photoRequest) {
        const controller = new AbortController();
        const abort = () => { if (!res.writableEnded) controller.abort(); };
        res.on('close', abort);
        try { return send(res, 200, await photos.recognize(body, user.id, controller.signal)); }
        finally { res.off('close', abort); }
      }
      if (req.method === 'GET' && path === '/api/session') return send(res, 200, view(row));
      /*
       * The institution's business workspace. Scoped to the session's organisation, never
       * to an id in the request, so members of another institution cannot read or write it.
       * Everyone in this organisation sees the same snapshot; a member's changes are
       * checked against what is stored (server/workspaceAccess.mjs).
       */
      /*
       * The institution's key, locked with its passphrase (server/workspaceKey.mjs). Every
       * member reads it to unlock the workspace in their own browser; only an administrator
       * sets it, and the server never sees the passphrase or the unlocked key. It can be set
       * before sync is switched on, so the first copy stored is already encrypted.
       */
      if (path === '/api/workspace/key') {
        if (req.method === 'GET') return send(res, 200, { key: keys.get(user.org_id) ?? null });
        if (req.method === 'PUT') {
          auth.limit(`admin:${user.id}`, 30);
          auth.permissions.check(user, 'manageKey');
          return send(res, 200, { key: keys.set(user, body) });
        }
      }
      if (path === '/api/workspace' || path === '/api/workspace/version') {
        // Off unless an administrator turned it on: nothing of the workspace leaves the
        // browser otherwise, and the server neither serves nor stores a copy.
        requireValue(features.enabled('workspaceSync', user.org_id), 403, '跨裝置同步未開啟，資料只存在這部裝置。');
      }
      // A few bytes, asked for every half minute: the whole copy is only fetched when it moved.
      if (req.method === 'GET' && path === '/api/workspace/version') return send(res, 200, { version: workspace.get(user.org_id)?.version ?? null });
      if (path === '/api/workspace') {
        if (req.method === 'GET') return send(res, 200, workspace.get(user.org_id) ?? {});
        // Until there is a key, nothing could be encrypted, so nothing is stored.
        if (req.method === 'PUT') requireValue(keys.get(user.org_id), 409, '機構尚未設定加密密語。請管理員在「設定」裡設定後再同步。');
        if (req.method === 'PUT') return send(res, 200, workspace.put(user, body));
        if (req.method === 'DELETE') {
          // Emptying the workspace empties the whole institution's copy, not one account's.
          requireValue(user.role === 'ADMIN', 403, '清空機構工作區需要管理員權限。');
          auth.permissions.check(user, 'manageKey');
          return send(res, 200, workspace.remove(user));
        }
      }
      /*
       * Retired in phase 5 (docs/AI_ASSISTANT.md 5.3): the key now lives only in the server's
       * .env and the browser never holds one, so there is nothing left to hand out or store
       * here. Answering 410 — not 404 — tells an out-of-date page why, and no code path keeps
       * reading `org_ai_settings`; the table itself is left for PR6 to clean up.
       */
      if (path === '/api/org/ai' || path === '/api/org/ai/key') throw new HttpError(410, 'AI 助手已改由伺服器代為呼叫，請更新頁面。');
      if (req.method === 'POST' && path === '/api/logout') {
        auth.transaction(() => { auth.run('DELETE FROM sessions WHERE hash=?', row.hash); auth.audit(user.id, 'logout'); });
        res.setHeader('Set-Cookie', cookie('', 0)); return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/password') {
        await auth.changePassword(row, body.oldPassword, body.password);
        res.setHeader('Set-Cookie', cookie('', 0)); return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && path === '/api/sessions') {
        auth.permissions.check(user, 'devices');
        return send(res, 200, { sessions: auth.all('SELECT id,created_at,seen_at,expires_at FROM sessions WHERE user_id=? AND expires_at>? AND seen_at>? ORDER BY created_at DESC', user.id, Date.now(), Date.now() - SESSION_IDLE_MS).map(s => ({ ...s, current: s.id === row.id })) });
      }
      if (req.method === 'POST' && path === '/api/sessions/revoke-others') {
        auth.permissions.check(user, 'revokeDevices');
        auth.transaction(() => { auth.run('DELETE FROM sessions WHERE user_id=? AND id<>?', user.id, row.id); auth.audit(user.id, 'other_sessions_revoked'); });
        return send(res, 200, { ok: true });
      }
      if (path.startsWith('/api/admin/')) {
        auth.assertSession(row, true);
        if (req.method === 'PUT' && path === '/api/admin/role-permissions') {
          auth.assertSession(row, 'platform');
          auth.limit(`admin:${user.id}`, 30);
          return send(res, 200, auth.permissions.update(user, body));
        }
        if (req.method === 'GET' && path === '/api/admin/users') {
          auth.permissions.check(user, 'directory');
          const { profiles } = auth.permissions.forUser(user);
          const users = auth.all('SELECT * FROM users WHERE org_id=? ORDER BY created_at,id', user.org_id)
            .filter(target => !hiddenTrialAdmin(user, target))
            .map((target, index) => profiles ? publicUser(target) : {
              id: 'row-' + index, name: target.id === user.id ? '本人' : (target.role === 'ADMIN' ? '管理員' : '成員') + ' ' + (index + 1),
              role: target.role, disabled: !!target.disabled, pending: !target.password_hash,
            });
          return send(res, 200, { users });
        }
        if (req.method === 'PUT' && path === '/api/admin/features') {
          // Where data goes is decided by whoever runs the site, so an institution's
          // administrator sees those switches but does not turn them. Its own AI assistant is
          // the exception (2026-10-23): that one is the institution's call, for its own
          // institution only. Naming another institution is refused, never silently rewritten.
          // A per-institution switch names its institution; without one it is the caller's own.
          requireValue(Object.hasOwn(FEATURES, body.key), 400, '沒有這個功能開關。');
          auth.limit(`admin:${user.id}`, 30);
          const orgId = body.orgId === undefined ? user.org_id : body.orgId;
          if (FEATURES[body.key].who === 'platform') auth.assertSession(row, 'platform');
          else requireValue(orgId === user.org_id || user.platform_admin === 1, 403, '機構管理員只可以切換本機構的功能開關。');
          // The list of every institution is the platform administrator's view only.
          return send(res, 200, { features: features.set(body.key, body.enabled, user.id, orgId), orgs: user.platform_admin ? features.byOrg() : [] });
        }
        // Every institution with its people counted and its own switches, for the platform administrator only.
        if (req.method === 'GET' && path === '/api/admin/orgs') {
          auth.assertSession(row, 'platform');
          const switches = features.byOrg();
          return send(res, 200, { orgs: listOrgs(auth).map(org => ({
            ...org, features: switches[org.id] ?? {},
            policies: { ADMIN: auth.permissions.policy(org.id, 'ADMIN'), MEMBER: auth.permissions.policy(org.id, 'MEMBER') },
          })) });
        }
        if (req.method === 'GET' && path === '/api/admin/audit') {
          auth.permissions.check(user, 'audit');
          // A moved account or another organisation's platform operator can appear in a
          // local event. Never disclose those identities across the organisation boundary.
          const show = user.platform_admin || (user.org_id !== 'org-trial' && auth.permissions.forUser(user).profiles);
          const events = auth.all(`SELECT a.id,a.time,a.action,
            CASE WHEN u.org_id=? THEN u.email END AS actor_email,
            CASE WHEN t.org_id=? THEN t.email END AS target_email,
            CASE WHEN t.id IS NULL THEN a.target END AS target FROM audit a
            LEFT JOIN users u ON u.id=a.actor LEFT JOIN users t ON t.id=a.target
            WHERE u.org_id=? OR t.org_id=? OR a.target=? OR substr(a.target,-length(?)-1)='@' || ?
            ORDER BY a.id DESC LIMIT 100`, ...Array(7).fill(user.org_id));
          return send(res, 200, { events: show ? events : events.map(({ id, time, action }) => ({ id, time, action, anonymous: true })) });
        }
        if (req.method === 'POST' && path === '/api/admin/users') {
          auth.limit(`admin:${user.id}`, 30);
          auth.permissions.check(user, 'invite');
          const result = auth.createUser(body, user.id); return send(res, 201, { user: result.user, link: link(result.token) });
        }
        const match = path.match(/^\/api\/admin\/users\/([\w-]+)(\/reset)?$/);
        if (match && req.method === 'PATCH' && !match[2]) {
          const { editRoles, changeStatus } = auth.permissions.forUser(user);
          requireValue(editRoles || changeStatus, 403, '沒有修改帳號的權限。');
          return send(res, 200, { user: auth.updateUser(row, match[1], body) });
        }
        if (match && req.method === 'POST' && match[2]) {
          auth.limit(`admin:${user.id}`, 30);
          auth.permissions.check(user, 'resetPasswords');
          const target = auth.userById(match[1]);
          requireValue(target && !target.disabled && target.org_id === user.org_id, 400, '帳號不存在或已停用。');
          auth.assertMayManage(user, target);
          const token = auth.transaction(() => auth.grant(target.id, user.id));
          return send(res, 200, { link: link(token) });
        }
      }
      throw new HttpError(404, '找不到接口。');
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 429 || status === 503) res.setHeader('Retry-After', status === 429 ? '900' : '5');
      // Never log request bodies, passwords, cookies, reset tokens or SQL values.
      if (status === 500) process.stderr.write('Account request failed unexpectedly.\n');
      if (!res.headersSent) send(res, status, { error: status === 500 ? '服務暫時不可用。' : error.message });
      else res.end();
    }
  });
  server.requestTimeout = 210_000; server.headersTimeout = 10_000; server.maxRequestsPerSocket = 100;
  return server;
}
