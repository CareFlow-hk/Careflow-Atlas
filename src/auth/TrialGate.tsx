import { useEffect, useState, type ReactNode } from 'react';
import { setWorkspaceAccount, useWorkspace } from '../app/store';
import type { Role } from '../app/capabilities';
import { districtDemo } from '../data/districtDemo';
import { DeviceLocationProvider } from '../location/DeviceLocationProvider';
import { DeviceLocationSettings } from '../location/DeviceLocationSettings';
import MemberPreview from './MemberPreview';
import { AccountContext } from './accountContext';

type Trial = { role: Role; showGuide?: boolean; expiresAt: number; ticket: string };
const memberOnly = location.pathname === '/member/';
const ticketKey = memberOnly ? 'careflow-atlas.member.ticket' : 'careflow-atlas.trial.ticket';
const rescan = '請重新掃描試用二維碼。';
const invalid = '試用已結束或二維碼無效，請向邀請人索取有效的二維碼。';

async function request(action: 'login' | 'resume' | 'logout', value: string) {
  const response = await fetch('/api/trial', {
    method: 'POST', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action === 'login' ? { action, code: value } : { action, ticket: value }),
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error(invalid);
    if (response.status === 429) throw new Error('試用人數較多，請稍後再掃描。');
    throw new Error('試用服務暫時未能連接，請稍後再掃描。');
  }
  return response.json();
}

// Read the fragment once, before rendering. The reusable code is never saved, and
// a second scan in the same tab must not fall back to the previous person's role.
async function enter(): Promise<Trial> {
  const code = location.hash.slice(1);
  if (code) history.replaceState(null, '', location.pathname);
  let saved = '';
  try {
    if (code) sessionStorage.removeItem(ticketKey);
    else saved = sessionStorage.getItem(ticketKey) ?? '';
  } catch { /* A scan can also be used without tab persistence. */ }
  if (!code && !saved) throw new Error(rescan);
  const result = await request(code ? 'login' : 'resume', code || saved);
  if (!['ADMIN', 'MEMBER'].includes(result.role) || !Number.isSafeInteger(result.expiresAt)) throw new Error(invalid);
  if (memberOnly && result.role !== 'MEMBER') throw new Error(invalid);
  const ticket = result.ticket ?? saved;
  try { sessionStorage.setItem(ticketKey, ticket); } catch { /* Only refresh needs a new scan. */ }
  return { ...result, ticket };
}

let opening: Promise<Trial> | undefined;
export default function TrialGate({ children }: { children: ReactNode }) {
  const [trial, setTrial] = useState<Trial>();
  const [message, setMessage] = useState('');
  const [guide, setGuide] = useState(0);
  const [settings, setSettings] = useState(false);
  useEffect(() => {
    let live = true;
    const scan = () => { if (location.hash) location.reload(); };
    window.addEventListener('hashchange', scan);
    // StrictMode can replay this effect. Exchange the code just once.
    opening ??= enter();
    void opening.then(async next => {
      if (!live) return;
      const role = next.role;
      if (role === 'MEMBER') {
        setGuide(next.showGuide === false ? 0 : 1);
        setTrial(next);
        return;
      }
      // A separate local namespace per demo role, never the actual account or organisation ID.
      setWorkspaceAccount({ id: 'qr-trial-' + role, name: '管理員試用', role });
      await useWorkspace.getState().initialize();
      if (!live) return;
      const workspace = useWorkspace.getState();
      if (!workspace.snapshot && !workspace.storageError) workspace.importSnapshot(districtDemo);
      setTrial(next);
    }).catch(error => {
      if (live) setMessage(error instanceof TypeError || !(error instanceof Error) || error.name === 'TimeoutError'
        ? '未能開啟試用，請檢查網絡及瀏覽器儲存設定，再掃描一次。' : error.message);
    });
    return () => { live = false; window.removeEventListener('hashchange', scan); };
  }, []);

  function finish(text: string) {
    try { sessionStorage.removeItem(ticketKey); } catch { /* Nothing to forget. */ }
    setTrial(undefined); setMessage(text); setWorkspaceAccount();
  }
  useEffect(() => {
    if (!trial) return;
    let live = true;
    const timer = window.setTimeout(() => finish(rescan), Math.max(0, trial.expiresAt - Date.now()));
    const check = () => {
      if (document.hidden) return;
      if (Date.now() >= trial.expiresAt) { finish(rescan); return; }
      void request('resume', trial.ticket).then(result => {
        if (live && result.showGuide) setGuide(n => n + 1);
      }).catch(error => {
        if (live && error instanceof Error && error.message === invalid) finish(invalid);
      });
    };
    const interval = window.setInterval(check, 60000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    return () => {
      live = false;
      window.clearTimeout(timer); window.clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
    };
  }, [trial]);

  if (message) return <main className="login-page"><section className="login-card">
    <p className="account-brand">CareFlow Atlas</p><h1>外展工作台試用</h1><p role="status">{message}</p>
    <a href="/">返回一般登入</a>
  </section></main>;
  if (!trial) return <main className="account-loading" role="status">正在開啟西營盤示範街區…</main>;
  const role = trial.role, name = role === 'ADMIN' ? '管理員試用' : '員工試用';
  const logout = () => {
    void request('logout', trial.ticket).catch(() => {});
    finish('已登出試用。' + rescan);
  };
  if (role === 'MEMBER') return <MemberPreview guide={guide} logout={logout}>{children}</MemberPreview>;
  return <DeviceLocationProvider accountId={'qr-trial-' + role} active allowPrompt={false}>
    <AccountContext.Provider value={{ name, role, busy: false, features: {}, workspace: 'device', openSettings: () => setSettings(true), logout }}>
      <div className="authenticated-app">
        {settings ? <section className="account-page" aria-label="設定">
          <header><div><h1>設定</h1><p>{name}</p></div><button onClick={() => setSettings(false)}>返回工作台</button></header>
          <section><h2>西營盤示範街區</h2>
            <p>請只使用虛構資料。改動只留在這部裝置的瀏覽器，登出後仍會保留。</p>
            <p>可試用樓層和單位管理、撤回記錄等功能。試用期間無法管理其他帳號。</p>
          </section>
          <DeviceLocationSettings />
          <button onClick={logout}>登出試用</button>
        </section> : <div className="authenticated-workspace">{children}</div>}
      </div>
    </AccountContext.Provider>
  </DeviceLocationProvider>;
}
