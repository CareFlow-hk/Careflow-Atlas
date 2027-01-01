import { useEffect, useState, type ReactNode } from 'react';
import type { Role } from '../app/capabilities';
import { clearTourProgress } from '../app/memberTourProgress';
import MemberPreview from './MemberPreview';
import TrialPreview from './TrialPreview';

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

// 只在渲染前读一次地址栏里的码。可重复使用的码不会存下来，
// 同一分页再扫一次也不能沿用上一个人的角色。
async function enter(): Promise<Trial> {
  const code = location.hash.slice(1);
  if (code) history.replaceState(null, '', location.pathname);
  if (code) clearTourProgress();
  let saved = '';
  try {
    if (code) sessionStorage.removeItem(ticketKey);
    else saved = sessionStorage.getItem(ticketKey) ?? '';
  } catch { /* 没有分页存储也能扫码试用。 */ }
  if (!code && !saved) throw new Error(rescan);
  const result = await request(code ? 'login' : 'resume', code || saved);
  if (!['ADMIN', 'MEMBER'].includes(result.role) || !Number.isSafeInteger(result.expiresAt)) throw new Error(invalid);
  if (memberOnly && result.role !== 'MEMBER') throw new Error(invalid);
  const ticket = result.ticket ?? saved;
  try { sessionStorage.setItem(ticketKey, ticket); } catch { /* 只有刷新才需要重新扫码。 */ }
  return { ...result, ticket };
}

let opening: Promise<Trial> | undefined;
export default function TrialGate({ children }: { children: ReactNode }) {
  const [trial, setTrial] = useState<Trial>();
  const [message, setMessage] = useState('');
  const [guide, setGuide] = useState(0);
  useEffect(() => {
    let live = true;
    const scan = () => { if (location.hash) location.reload(); };
    window.addEventListener('hashchange', scan);
    // StrictMode 会把这个副作用重放一次，所以码只换一次。
    opening ??= enter();
    void opening.then(next => {
      if (!live) return;
      if (next.role === 'MEMBER') setGuide(next.showGuide === false ? 0 : 1);
      // 预览页自己建立只在内存里的工作区；票据从不指向任何账号。
      setTrial(next);
    }).catch(error => {
      if (live) setMessage(error instanceof TypeError || !(error instanceof Error) || error.name === 'TimeoutError'
        ? '未能開啟試用，請檢查網絡及瀏覽器儲存設定，再掃描一次。' : error.message);
    });
    return () => { live = false; window.removeEventListener('hashchange', scan); };
  }, []);

  function finish(text: string) {
    clearTourProgress();
    try { sessionStorage.removeItem(ticketKey); } catch { /* 没有东西要清。 */ }
    // 预览页卸载时丢掉它的内存工作区；闸门从不碰真实账号。
    setTrial(undefined); setMessage(text);
  }
  useEffect(() => {
    if (!trial) return;
    let live = true;
    const timer = window.setTimeout(() => finish(rescan), Math.max(0, trial.expiresAt - Date.now()));
    const check = () => {
      if (document.hidden) return;
      if (Date.now() >= trial.expiresAt) { finish(rescan); return; }
      void request('resume', trial.ticket).then(result => {
        if (!live) return;
        // 服务器每次检查都重新读这张票据：角色变了就结束试用，到期时间缩短了就跟着缩短，
        // 不管是哪一个分页在看。
        if (result.role !== trial.role) { finish(invalid); return; }
        if (result.expiresAt < trial.expiresAt) setTrial({ ...trial, expiresAt: result.expiresAt });
        if (result.showGuide) setGuide(n => n + 1);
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
  const role = trial.role;
  const logout = () => {
    void request('logout', trial.ticket).catch(() => {});
    finish('已登出試用。' + rescan);
  };
  if (role === 'MEMBER') return <MemberPreview guide={guide} logout={logout}>{children}</MemberPreview>;
  return <TrialPreview guide={guide} logout={logout}>{children}</TrialPreview>;
}
