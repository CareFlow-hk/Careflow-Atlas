import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { setWorkspaceAccount, useWorkspace } from '../app/store';
import { districtDemo } from '../data/districtDemo';
import { DeviceLocationProvider } from '../location/DeviceLocationProvider';
import { DeviceLocationSettings } from '../location/DeviceLocationSettings';
import { AccountContext } from './accountContext';
import { MemberTourSignalContext } from '../app/memberTourSignal';

const account = { id: 'isolated-member-preview', name: '員工試用', role: 'MEMBER', preview: true } as const;

/**
 * 試用由「空白記錄」開始：大廈、樓層、單位等結構保留，但沒有任何到訪或跟進，
 * 所以地圖上所有大廈都未上色，同事做的每一步都看得到實際效果。
 */
const recordFreeDemo = {
  ...districtDemo,
  visits: [],
  observations: [],
  followUpEvents: [],
};

/** No workspace key, organisation namespace, real operator, or persistent storage. */
export default function MemberPreview({ children, guide, logout, busy = false, error }: {
  children: ReactNode; guide: number; logout: () => void; busy?: boolean; error?: string;
}) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(false);
  // 「重看導覽」是同事自己按的：与 TrialGate 的网络变化信号（guide）分开传，
  // 这样导览进行中也能随时从第 1 屏重来，而网络变化不会打断正在看的这一屏。
  const [replaySeq, setReplaySeq] = useState(0);
  // 設定頁不另起一層：它挂進 App 畫出來的宿主裡，頭部的帳號選單才找得到。
  const [settingsHost, setSettingsHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setWorkspaceAccount(account);
    useWorkspace.getState().importSnapshot(recordFreeDemo);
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
  useEffect(() => {
    if (!settings) { setSettingsHost(null); return; }
    // App 在同一個 commit 裡畫出宿主，所以這裡一定找得到；找不到就不畫設定頁。
    setSettingsHost(document.querySelector<HTMLElement>('.account-settings-host'));
  }, [settings]);
  if (!ready) return <main className="account-loading">正在準備示範街區…</main>;
  const replay = () => { setSettings(false); setReplaySeq(n => n + 1); };
  return <DeviceLocationProvider accountId={account.id} active allowPrompt={false} temporary>
    <MemberTourSignalContext.Provider value={{ replaySeq }}>
      <AccountContext.Provider value={{ ...account, preview: { guide, replay },
        busy, features: {}, workspace: 'device', openSettings: () => setSettings(true), settingsOpen: settings, closeSettings: () => setSettings(false), logout }}>
        <div className="authenticated-app">
          {error && <p className="account-error" role="alert">{error}</p>}
          <div className="authenticated-workspace">{children}</div>
          {settings && settingsHost && createPortal(<section className="account-page" aria-label="設定">
            <header><div><h1>員工試用</h1><p>西營盤示範街區</p></div><button data-guide="return-workbench" onClick={() => setSettings(false)}>返回工作台</button></header>
            <section><h2>試用說明</h2><p>只使用虛構資料。記錄只在本頁保留，重新整理、關閉或結束試用後會重置。</p>
              <p className="trial-contact">員工可記錄探訪及跟進事項。管理員可管理團隊及查看進度。若想試用管理員功能，或開啟跨裝置同步、AI 協助、照片回錄等更多功能，請與 CareFlow 項目組聯絡。</p>
              <button onClick={replay}>重看導覽</button>
            </section>
            {/* 定位狀態（預設關閉）：導覽只看狀態，不會開啟定位，也不會彈權限請求。 */}
            <DeviceLocationSettings temporary />
            <section><h2>結束試用</h2><p>結束後這次試用的資料會全部清除。</p>
              <button disabled={busy} onClick={logout}>結束試用</button>
            </section>
            {/* 導覽卡片停靠槽。 */}
            <div data-practice="settings" />
          </section>, settingsHost)}
        </div>
      </AccountContext.Provider>
    </MemberTourSignalContext.Provider>
  </DeviceLocationProvider>;
}
