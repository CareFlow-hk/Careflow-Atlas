import { useEffect, useState, type ReactNode } from 'react';
import { setWorkspaceAccount, useWorkspace } from '../app/store';
import { districtDemo } from '../data/districtDemo';
import { DeviceLocationProvider } from '../location/DeviceLocationProvider';
import { DeviceLocationSettings } from '../location/DeviceLocationSettings';
import { AccountContext } from './accountContext';

const account = { id: 'isolated-member-preview', name: '員工試用', role: 'MEMBER', preview: true } as const;

/** No workspace key, organisation namespace, real operator, or persistent storage. */
export default function MemberPreview({ children, guide, logout }: {
  children: ReactNode; guide: number; logout: () => void;
}) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(false);
  const [manual, setManual] = useState(0);
  useEffect(() => {
    setWorkspaceAccount(account);
    useWorkspace.getState().importSnapshot(districtDemo);
    setReady(true);
    // Browsers can restore the entire JS heap on Back. Drop it on pagehide and
    // restart from the bundled district before showing a restored page.
    const release = () => {
      if (useWorkspace.getState().operator?.accountId === account.id) setWorkspaceAccount();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    window.addEventListener('pagehide', release);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', release);
      window.removeEventListener('pageshow', restore);
      release();
    };
  }, []);
  if (!ready) return <main className="account-loading">正在準備示範街區…</main>;
  const replay = () => { setSettings(false); setManual(n => n + 1); };
  return <DeviceLocationProvider accountId={account.id} active allowPrompt={false} temporary>
    <AccountContext.Provider value={{ ...account, preview: { guide: guide + manual, replay },
      busy: false, features: {}, workspace: 'device', openSettings: () => setSettings(true), logout }}>
      <div className="authenticated-app">
        <div className="authenticated-workspace" hidden={settings}>{children}</div>
        {settings && <section className="account-page" aria-label="設定">
          <header><div><h1>員工試用</h1><p>西營盤示範街區</p></div><button onClick={() => setSettings(false)}>返回工作台</button></header>
          <section><h2>試用說明</h2><p>只使用虛構資料。記錄只在本頁保留，重新整理、關閉或結束試用後會重置。</p>
            <p>若想試用管理員功能，請與 CareFlow 項目組聯絡。</p>
            <button onClick={replay}>重看導覽</button>
          </section>
          <DeviceLocationSettings temporary />
          <button onClick={logout}>結束試用</button>
        </section>}
      </div>
    </AccountContext.Provider>
  </DeviceLocationProvider>;
}
