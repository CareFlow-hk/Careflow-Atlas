import { useEffect, useState, type ReactNode } from 'react';
import { setWorkspaceAccount, useWorkspace } from '../app/store';
import { districtDemo } from '../data/districtDemo';
import { DeviceLocationProvider } from '../location/DeviceLocationProvider';
import { DeviceLocationSettings } from '../location/DeviceLocationSettings';
import { AccountContext } from './accountContext';

import { DemoTeam } from './DemoTeam';
import type { Role } from '../app/capabilities';

const accounts = {
  ADMIN: { id: 'isolated-manager-preview', name: '管理員試用', role: 'ADMIN', preview: true },
  MEMBER: { id: 'isolated-member-preview', name: '員工試用', role: 'MEMBER', preview: true },
} as const;

/** No workspace key, organisation namespace, real operator, or persistent storage. */
export default function TrialPreview({ role, children, guide, logout, error, busy = false }: {
  role: Role; children: ReactNode; guide: number; logout: () => void; error?: string; busy?: boolean;
}) {
  const account = accounts[role];
  const manager = role === 'ADMIN';
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(manager);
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
  }, [account]);
  if (!ready) return <main className="account-loading">正在準備示範街區…</main>;
  const replay = () => { setSettings(false); setManual(n => n + 1); };
  return <DeviceLocationProvider accountId={account.id} active allowPrompt={false} temporary>
    <AccountContext.Provider value={{ ...account, preview: { guide: guide + manual, replay },
      busy, features: {}, workspace: 'device', openSettings: () => setSettings(true), settingsOpen: settings, closeSettings: () => setSettings(false), logout }}>
      <div className="authenticated-app">
        {error && <p className="account-error" role="alert">{error}</p>}
        <div className="authenticated-workspace trial-workspace" hidden={settings}>{children}</div>
        <section className="account-page trial-settings" aria-label="設定" hidden={!settings}>
          <header><div><h1>{account.name}</h1><p>西營盤示範街區</p></div>
            <button onClick={() => setSettings(false)}>{manager ? '開啟工作台' : '返回工作台'}</button>
          </header>
          <div data-practice="settings" />
          {manager ? <DemoTeam /> : <section><h2>試用說明</h2>
            <p>只使用虛構資料。記錄只在本頁保留，重新整理、關閉或結束試用後會重置。</p>
            <p className="trial-contact">員工可記錄探訪及跟進事項。管理員可管理團隊及查看進度。若想試用管理員功能或開啟更多功能，請與 CareFlow 項目組聯絡。</p>
            <button onClick={replay}>重看導覽</button>
          </section>}
          <DeviceLocationSettings temporary />
          <button disabled={busy} onClick={logout}>結束試用</button>
        </section>
      </div>
    </AccountContext.Provider>
  </DeviceLocationProvider>;
}
